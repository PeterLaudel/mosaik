import { z } from "zod";
import { pseudonymizationCheckResultSchema } from "./contract";
import { ConflictError } from "@/shared/errors";
import { Session, SessionCreate, SessionPage } from "./model";
import { SessionsRepository } from "./repository";

export type PseudonymizationCheckResult = z.infer<typeof pseudonymizationCheckResultSchema>;

export class SessionsService {
  constructor(private readonly sessionsRepository: SessionsRepository) {}

  async find(id: number): Promise<Session> {
    return this.sessionsRepository.find(id);
  }

  async filter(
    params: Parameters<SessionsRepository["filter"]>[0],
  ): Promise<{ rows: Session[]; total: number }> {
    return this.sessionsRepository.filter(params);
  }

  async findOpenSession(patientId: number): Promise<Session | null> {
    return this.sessionsRepository.findOpenSession(patientId);
  }

  async findPreviousSession(patientId: number, sessionNumber: number): Promise<Session | null> {
    return this.sessionsRepository.findPreviousSession(patientId, sessionNumber);
  }

  async createDraft(patientId: number): Promise<Session> {
    const patient = await this.sessionsRepository.findPatient(patientId);
    const sessionNumber = await this.sessionsRepository.nextSessionNumber(patient);
    const previousSession = await this.sessionsRepository.findPreviousSession(
      patientId,
      sessionNumber,
    );

    return this.sessionsRepository.create({
      patient,
      therapeutId: null,
      sessionDate: new Date().toISOString().slice(0, 10),
      sessionNumber,
      durationMinutes: 50,
      sessionType: "Einzelgespräch",
      phase: null,
      moodStart: null,
      moodEnd: null,
      riskLevel: null,
      interventions: [],
      clinicalNotes: null,
      nextSessionPlan: null,
      status: "draft",
      deletedAt: null,
      pseudonymizedNotes: null,
      pseudonymizedNextPlan: null,
      pseudonymizationStatus: null,
      transcription: null,
      transcriptionStatus: null,
      givenHomework: [],
      reviewHomework:
        previousSession?.givenHomework.map((h) => ({
          description: h.description,
          status: "open" as const,
        })) ?? [],
    });
  }

  async update(id: number, data: Partial<SessionCreate>): Promise<Session> {
    const existing = await this.sessionsRepository.find(id);

    if (isTranscribing(existing)) {
      // The worker writes the transcription into the notes, so they are locked until it is done,
      // and finalizing waits for it so that pseudonymization runs on the reviewed notes. An
      // autosave that resends the unchanged notes is fine.
      const changesNotes = data.clinicalNotes !== undefined && data.clinicalNotes !== existing.clinicalNotes;
      if (changesNotes) throw new ConflictError("The notes cannot be changed while the handwriting is transcribed");
      if (data.status === "final") throw new ConflictError("A session cannot be finalized while the handwriting is transcribed");
    }

    return this.sessionsRepository.update({ ...existing, ...data, id });
  }

  async findPages(id: number): Promise<SessionPage[]> {
    const session = await this.sessionsRepository.find(id);
    return this.sessionsRepository.findPages(session);
  }

  async savePages(id: number, pages: SessionPage[]): Promise<SessionPage[]> {
    const session = await this.sessionsRepository.find(id);

    if (session.status === "final") throw new ConflictError("The pages of a final session cannot be changed");
    // Once ended, the transcription must keep matching the pages it was made from.
    if (session.transcriptionStatus !== null) throw new ConflictError("The pages of an ended session cannot be changed");

    return this.sessionsRepository.replacePages(session, pages);
  }

  /** "Sitzung beenden": queues the handwritten pages for transcription. The session stays a draft. */
  /** `lineImages` holds, per written page, one PNG per line. */
  async end(id: number, lineImages: string[][]): Promise<Session> {
    const session = await this.sessionsRepository.find(id);

    if (session.status === "final") throw new ConflictError("A final session cannot be ended");
    if (session.pageCount === 0) return session;
    if (session.transcriptionStatus !== null) return session;
    if (lineImages.length !== session.pageCount) {
      throw new ConflictError(`Expected line images for ${session.pageCount} pages, got ${lineImages.length}`);
    }

    await this.sessionsRepository.end(session, lineImages);
    return this.sessionsRepository.find(id);
  }

  async getPseudonymizedText(sessionIds: number[]): Promise<PseudonymizationCheckResult> {
    let sessions = await this.findAll(sessionIds);

    // Safety net: a session can be "final" with no pseudonymization ever queued (e.g. finalized
    // before this feature existed). Without this it would show "pending" forever with nothing
    // in the outbox to resolve it.
    const orphaned = sessions.filter((session) => session.pseudonymizationStatus === null);
    if (orphaned.length > 0) {
      await Promise.all(
        orphaned.map((session) => this.sessionsRepository.enqueuePseudonymizationIfMissing(session)),
      );
      sessions = await this.findAll(sessionIds);
    }

    if (sessions.some((session) => session.pseudonymizationStatus === "failed")) {
      return { status: "failed" };
    }
    if (sessions.some((session) => session.pseudonymizationStatus !== "done")) {
      return { status: "pending" };
    }

    const text = sessions
      .map((session) =>
        [session.pseudonymizedNotes, session.pseudonymizedNextPlan].filter(Boolean).join("\n\n"),
      )
      .filter(Boolean)
      .join("\n\n---\n\n");

    return { status: "ready", text };
  }

  private findAll(sessionIds: number[]): Promise<Session[]> {
    return Promise.all(sessionIds.map((id) => this.sessionsRepository.find(id)));
  }
}

function isTranscribing(session: Session): boolean {
  return session.transcriptionStatus === "pending" || session.transcriptionStatus === "failed";
}
