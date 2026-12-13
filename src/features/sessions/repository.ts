import { Database } from "@/initialize";
import { Session, SessionPage, SessionPatient, SessionCreate, SessionUpdate } from "./model";
import { GivenHomework, ReviewHomework } from "./homework";
import { sessionSelector } from "./selector";
import { OutboxRepository } from "@/shared/outbox/repository";
import { mergeIntoNotes } from "./transcription/transcription";

export class SessionsRepository {
  constructor(private readonly database: Database) {}

  async find(id: number): Promise<Session> {
    return await sessionSelector(this.database)
      .where("sessions.id", "=", id)
      .where("sessions.deletedAt", "is", null)
      .executeTakeFirstOrThrow() as unknown as Session;
  }

  async filter({
    patientId,
    status,
    page = 0,
    pageSize = 50,
  }: {
    patientId?: number;
    status?: Session["status"];
    page?: number;
    pageSize?: number;
  }): Promise<{ rows: Session[]; total: number }> {
    let query = sessionSelector(this.database)
      .where("sessions.deletedAt", "is", null);

    if (patientId !== undefined) {
      query = query.where("sessions.patientId", "=", patientId);
    }
    if (status !== undefined) {
      query = query.where("sessions.status", "=", status);
    }

    const [rawRows, countResult] = await Promise.all([
      query
        .orderBy("sessions.sessionDate", "desc")
        .orderBy("sessions.id", "desc")
        .limit(pageSize)
        .offset(page * pageSize)
        .$castTo<Session>()
        .execute(),
      this.database
        .selectFrom("sessions")
        .select(this.database.fn.countAll<number>().as("total"))
        .where("sessions.deletedAt", "is", null)
        .$if(patientId !== undefined, (qb) => qb.where("sessions.patientId", "=", patientId!))
        .$if(status !== undefined, (qb) => qb.where("sessions.status", "=", status!))
        .executeTakeFirstOrThrow(),
    ]);

    return { rows: rawRows, total: Number(countResult.total) };
  }

  async findOpenSession(patientId: number): Promise<Session | null> {
    const row = await sessionSelector(this.database)
      .where("sessions.patientId", "=", patientId)
      .where("sessions.status", "=", "draft")
      .where("sessions.deletedAt", "is", null)
      .$castTo<Session>()
      .executeTakeFirst();

    return row ?? null;
  }

  async findPreviousSession(patientId: number, currentSessionNumber: number): Promise<Session | null> {
    const row = await sessionSelector(this.database)
      .where("sessions.patientId", "=", patientId)
      .where("sessions.sessionNumber", "=", currentSessionNumber - 1)
      .where("sessions.deletedAt", "is", null)
      .$castTo<Session>()
      .executeTakeFirst();

    return row ?? null;
  }

  async nextSessionNumber(patient: Pick<SessionPatient, "id">): Promise<number> {
    const result = await this.database
      .selectFrom("sessions")
      .select(this.database.fn.max("sessionNumber").as("max"))
      .where("sessions.patientId", "=", patient.id)
      .executeTakeFirst();

    return (result?.max ?? 0) + 1;
  }

  async findPatient(patientId: number): Promise<SessionPatient> {
    const patient = await this.database
      .selectFrom("patients")
      .select(["id", "name", "surname", "birthdate", "street", "zip", "city"])
      .where("id", "=", patientId)
      .executeTakeFirstOrThrow();
    const { street, zip, city, ...rest } = patient;
    return { ...rest, address: { street, zip, city } };
  }

  /** Names of all therapeuts, so pseudonymization can strip them from session notes. */
  async findTherapeutNames(): Promise<{ name: string; surname: string }[]> {
    return this.database.selectFrom("therapeuts").select(["name", "surname"]).execute();
  }

  async create(session: SessionCreate): Promise<Session> {
    const { givenHomework, reviewHomework } = session;
    const data = this.toRow(session);
    const isFinal = data.status === "final";

    const id = await this.database.transaction().execute(async (trx) => {
      const { id: createdId } = await trx
        .insertInto("sessions")
        .values(isFinal ? { ...data, pseudonymizationStatus: "pending" } : data)
        .returning(["id"])
        .executeTakeFirstOrThrow();

      await this.replaceHomework(createdId, givenHomework, reviewHomework, trx);
      if (isFinal) await this.enqueueFinalized(createdId, trx);

      return createdId;
    });

    return this.find(id);
  }

  async update(session: SessionUpdate): Promise<Session> {
    const { id, givenHomework, reviewHomework } = session;
    const data = this.toRow(session);

    await this.database.transaction().execute(async (trx) => {
      const { status: previousStatus } = await trx
        .selectFrom("sessions")
        .select("status")
        .where("sessions.id", "=", id)
        .executeTakeFirstOrThrow();
      const isFinalizing = data.status === "final" && previousStatus !== "final";

      await trx
        .updateTable("sessions")
        .set(isFinalizing ? { ...data, pseudonymizationStatus: "pending" } : data)
        .where("sessions.id", "=", id)
        .executeTakeFirstOrThrow();

      await this.replaceHomework(id, givenHomework, reviewHomework, trx);
      if (isFinalizing) await this.enqueueFinalized(id, trx);
    });

    return this.find(id);
  }

  async findPages(session: Pick<Session, "id">): Promise<SessionPage[]> {
    const rows = await this.database
      .selectFrom("session_pages")
      .select("strokes")
      .where("session_pages.sessionId", "=", session.id)
      .orderBy("session_pages.position", "asc")
      .execute();

    // ParseJSONResultsPlugin has already parsed the stored JSON (as it does for interventions).
    return rows.map((row) => ({ strokes: row.strokes as unknown as SessionPage["strokes"] }));
  }

  // Deviates from "children are saved with their parent": pages are saved on their own
  // debounce while the pen is in use and can be megabytes of strokes, so sending them with
  // every session update (and returning them from every session read) would be wasteful.
  async replacePages(session: Pick<Session, "id">, pages: SessionPage[]): Promise<SessionPage[]> {
    await this.database.transaction().execute(async (trx) => {
      await trx.deleteFrom("session_pages").where("session_pages.sessionId", "=", session.id).execute();
      if (pages.length === 0) return;

      const rows = pages.map((page, position) => ({
        sessionId: session.id,
        position,
        strokes: JSON.stringify(page.strokes),
      }));
      await trx.insertInto("session_pages").values(rows).execute();
    });

    return this.findPages(session);
  }

  /**
   * Stores the rendered page images and queues the session for transcription. Like
   * enqueuePseudonymizationIfMissing, the WHERE on an empty status makes this idempotent:
   * only the first call wins, so ending twice neither overwrites the images nor queues again.
   */
  async end(session: Pick<Session, "id">, lineImages: string[][]): Promise<void> {
    await this.database.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable("sessions")
        .set({ transcriptionStatus: "pending" })
        .where("sessions.id", "=", session.id)
        .where("sessions.transcriptionStatus", "is", null)
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) === 0) return;

      for (const [position, lines] of lineImages.entries()) {
        await trx
          .updateTable("session_pages")
          .set({ lineImages: JSON.stringify(lines) })
          .where("session_pages.sessionId", "=", session.id)
          .where("session_pages.position", "=", position)
          .execute();
      }

      const outboxRepository = new OutboxRepository(trx);
      await outboxRepository.enqueue({ eventType: "session.ended", payload: { sessionId: session.id } });
    });
  }

  /** Per page, in order: the PNGs of its lines, top to bottom. */
  async findLineImages(session: Pick<Session, "id">): Promise<string[][]> {
    const rows = await this.database
      .selectFrom("session_pages")
      .select("lineImages")
      .where("session_pages.sessionId", "=", session.id)
      .orderBy("session_pages.position", "asc")
      .execute();

    return rows.map((row) => {
      if (row.lineImages === null) throw new Error(`Page of session ${session.id} has no line images`);
      // ParseJSONResultsPlugin has already parsed the stored JSON array
      return row.lineImages as unknown as string[];
    });
  }

  /**
   * Stores the transcription and merges it into the notes. Only these columns are written:
   * the therapist may have changed mood, plan or homework while the worker was reading.
   */
  async completeTranscription(session: Pick<Session, "id">, transcription: string): Promise<void> {
    await this.database.transaction().execute(async (trx) => {
      const { clinicalNotes } = await trx
        .selectFrom("sessions")
        .select("clinicalNotes")
        .where("sessions.id", "=", session.id)
        .executeTakeFirstOrThrow();
      const mergedNotes = mergeIntoNotes(clinicalNotes, transcription);

      await trx
        .updateTable("sessions")
        .set({ clinicalNotes: mergedNotes, transcription, transcriptionStatus: "done" })
        .where("sessions.id", "=", session.id)
        .execute();
    });
  }

  async failTranscription(session: Pick<Session, "id">): Promise<void> {
    await this.database
      .updateTable("sessions")
      .set({ transcriptionStatus: "failed" })
      .where("sessions.id", "=", session.id)
      .execute();
  }

  // Callers often pass a Session they read (pseudonymizer, service.update), which carries the
  // derived pageCount; it is not a column, so it is dropped here along with the child lists.
  private toRow(session: SessionCreate & Partial<Pick<Session, "pageCount">>) {
    // Homework is stored in its own table (see replaceHomework), so it is split off here.
    const { interventions, patient, givenHomework, reviewHomework, pageCount, ...columns } = session;
    return { ...columns, interventions: JSON.stringify(interventions), patientId: patient.id };
  }

  private async enqueueFinalized(sessionId: number, trx: Database) {
    await new OutboxRepository(trx).enqueue({
      eventType: "session.finalized",
      payload: { sessionId },
    });
  }

  private async replaceHomework(
    sessionId: number,
    givenHomework: GivenHomework[],
    reviewHomework: ReviewHomework[],
    trx: Database
  ) {
    await trx.deleteFrom("homework").where("homework.sessionId", "=", sessionId).execute();

    const rows = [
      ...givenHomework.map((h) => ({ sessionId, type: "given" as const, description: h.description, status: null })),
      ...reviewHomework.map((h) => ({ sessionId, type: "review" as const, description: h.description, status: h.status })),
    ];

    if (rows.length === 0) return;
    await trx.insertInto("homework").values(rows).execute();
  }

  // Safety net for sessions finalized before pseudonymization/outbox existed (or any other
  // path that left status "final" without ever enqueueing a pseudonymize job). The WHERE
  // clause makes this idempotent: only the first caller to see a null status wins the update
  // and enqueues, so concurrent calls can't create duplicate outbox events for the same session.
  async enqueuePseudonymizationIfMissing(session: Pick<Session, "id">): Promise<void> {
    await this.database.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable("sessions")
        .set({ pseudonymizationStatus: "pending" })
        .where("id", "=", session.id)
        .where("pseudonymizationStatus", "is", null)
        .executeTakeFirst();

      if (Number(result.numUpdatedRows) > 0) {
        await new OutboxRepository(trx).enqueue({
          eventType: "session.finalized",
          payload: { sessionId: session.id },
        });
      }
    });
  }

  async softDelete(session: Pick<Session, "id">): Promise<void> {
    await this.database
      .updateTable("sessions")
      .set({ deletedAt: new Date().toISOString() })
      .where("sessions.id", "=", session.id)
      .execute();
  }
}
