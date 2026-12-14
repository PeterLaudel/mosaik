import { getDb } from "@/initialize";
import { SessionsRepository } from "./repository";
import { sessionFactory } from "factories/sessions";
import { patientFactory } from "factories/patients";
import { therapeutFactory } from "factories/therapeuts";
import { sessionPageFactory } from "factories/sessionPages";
import { Session } from "./model";

describe("SessionsRepository", () => {
  let sessionsRepository: SessionsRepository;

  beforeEach(() => {
    sessionsRepository = new SessionsRepository(getDb());
  });

  describe("#find", () => {
    it("returns a session by id", async () => {
      const row = await sessionFactory.create();

      const found = await sessionsRepository.find(row.id);

      expect(found).toMatchObject({
        id: row.id,
        patientId: row.patientId,
        sessionDate: row.sessionDate,
        sessionNumber: row.sessionNumber,
        status: row.status,
        interventions: row.interventions as unknown as string[],
        patient: expect.objectContaining({ id: row.patientId }),
      });
    });

    it("throws when the session does not exist", async () => {
      await expect(sessionsRepository.find(999)).rejects.toThrow();
    });

    it("throws when the session is soft-deleted", async () => {
      const session = await sessionFactory.create();
      await sessionsRepository.softDelete(session);

      await expect(sessionsRepository.find(session.id)).rejects.toThrow();
    });
  });

  describe("#filter", () => {
    it("returns all non-deleted sessions when no filter is given", async () => {
      const sessions = await sessionFactory.createList(3);

      const { rows, total } = await sessionsRepository.filter({});

      expect(total).toBe(3);
      expect(rows.map((s) => s.id)).toEqual(
        expect.arrayContaining(sessions.map((s) => s.id))
      );
    });

    it("filters by patientId", async () => {
      const target = await sessionFactory.create();
      await sessionFactory.create(); // different patient

      const { rows, total } = await sessionsRepository.filter({
        patientId: target.patientId,
      });

      expect(total).toBe(1);
      expect(rows[0].id).toBe(target.id);
    });

    it("filters by status", async () => {
      const final = await sessionFactory.create({ status: "final" });
      await sessionFactory.create({ status: "draft" });

      const { rows, total } = await sessionsRepository.filter({ status: "final" });

      expect(total).toBe(1);
      expect(rows[0].id).toBe(final.id);
    });

    it("excludes soft-deleted sessions", async () => {
      const kept = await sessionFactory.create();
      const deleted = await sessionFactory.create();
      await sessionsRepository.softDelete(deleted);

      const { rows, total } = await sessionsRepository.filter({});

      expect(total).toBe(1);
      expect(rows[0].id).toBe(kept.id);
    });

    it("returns rows ordered by sessionDate descending", async () => {
      const patient = await patientFactory.create();
      const db = getDb();

      await db
        .insertInto("sessions")
        .values([
          { patientId: patient.id, sessionDate: "2024-01-01", sessionNumber: 1, interventions: "[]", sessionType: "Einzelgespräch", status: "draft" },
          { patientId: patient.id, sessionDate: "2024-03-01", sessionNumber: 2, interventions: "[]", sessionType: "Einzelgespräch", status: "draft" },
          { patientId: patient.id, sessionDate: "2024-02-01", sessionNumber: 3, interventions: "[]", sessionType: "Einzelgespräch", status: "draft" },
        ])
        .execute();

      const { rows } = await sessionsRepository.filter({ patientId: patient.id });

      expect(rows.map((r) => r.sessionDate)).toEqual([
        "2024-03-01",
        "2024-02-01",
        "2024-01-01",
      ]);
    });
  });

  describe("#nextSessionNumber", () => {
    it("returns 1 when the patient has no sessions", async () => {
      const patient = await patientFactory.create();

      const next = await sessionsRepository.nextSessionNumber(patient);

      expect(next).toBe(1);
    });

    it("returns one more than the current highest session number", async () => {
      const patient = await patientFactory.create();
      const session = await sessionFactory.create({
        patientId: patient.id
      });
      await getDb()
        .updateTable("sessions")
        .set({ sessionNumber: 5 })
        .where("id", "=", session.id)
        .execute();

      const next = await sessionsRepository.nextSessionNumber(patient);

      expect(next).toBe(6);
    });
  });

  describe("#findPatient", () => {
    it("returns the session view of the patient", async () => {
      const patient = await patientFactory.create();

      const sessionPatient = await sessionsRepository.findPatient(patient.id);

      expect(sessionPatient).toEqual({
        id: patient.id,
        name: patient.name,
        surname: patient.surname,
        birthdate: patient.birthdate,
        address: { street: patient.street, city: patient.city, zip: patient.zip },
      });
    });
  });

  describe("#findTherapeutNames", () => {
    it("returns the names of all therapeuts", async () => {
      const therapeut = await therapeutFactory.create();

      expect(await sessionsRepository.findTherapeutNames()).toEqual([
        { name: therapeut.name, surname: therapeut.surname },
      ]);
    });
  });

  describe("#create", () => {
    it("creates a new session", async () => {
      const patientRow = await patientFactory.create();
      const patient = await sessionsRepository.findPatient(patientRow.id);

      const session = await sessionsRepository.create({
        patient,
        therapeutId: null,
        sessionDate: "2024-06-01",
        sessionNumber: 1,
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
        reviewHomework: [],
      });

      expect(session).toMatchObject({
        id: expect.any(Number),
        patientId: patient.id,
        sessionDate: "2024-06-01",
        sessionNumber: 1,
        status: "draft",
        interventions: [],
      });
    });

    it("persists interventions as a JSON array", async () => {
      const patientRow = await patientFactory.create();
      const patient = await sessionsRepository.findPatient(patientRow.id);
      const interventions = ["Psychoedukation", "EMDR"];

      const session = await sessionsRepository.create({
        patient,
        therapeutId: null,
        sessionDate: "2024-06-01",
        sessionNumber: 1,
        durationMinutes: 50,
        sessionType: "Einzelgespräch",
        phase: null,
        moodStart: null,
        moodEnd: null,
        riskLevel: null,
        interventions,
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
        reviewHomework: [],
      });

      expect(session.interventions).toEqual(interventions);
    });

    it("enqueues a session.finalized outbox event and marks pseudonymization pending when created as final", async () => {
      const patientRow = await patientFactory.create();
      const patient = await sessionsRepository.findPatient(patientRow.id);

      const session = await sessionsRepository.create({
        patient,
        therapeutId: null,
        sessionDate: "2024-06-01",
        sessionNumber: 1,
        durationMinutes: 50,
        sessionType: "Einzelgespräch",
        phase: null,
        moodStart: null,
        moodEnd: null,
        riskLevel: null,
        interventions: [],
        clinicalNotes: null,
        nextSessionPlan: null,
        status: "final",
        deletedAt: null,
        pseudonymizedNotes: null,
        pseudonymizedNextPlan: null,
        pseudonymizationStatus: null,
        transcription: null,
        transcriptionStatus: null,
        givenHomework: [],
        reviewHomework: [],
      });

      const outboxRows = await getDb().selectFrom("outbox").selectAll().execute();
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]).toMatchObject({
        eventType: "session.finalized",
        payload: { sessionId: session.id },
      });
      expect(session.pseudonymizationStatus).toBe("pending");
    });
  });

  describe("#update", () => {
    it("updates an existing session", async () => {
      const patientRow = await patientFactory.create();
      const patient = await sessionsRepository.findPatient(patientRow.id);
      const session = await sessionFactory.create({
        patientId: patient.id
      });

      const updated = await sessionsRepository.update({
        ...session,
        patient,
        sessionType: session.sessionType as Session["sessionType"],
        phase: session.phase as Session["phase"],
        interventions: session.interventions as unknown as string[],
        riskLevel: "high",
        status: "final",
        givenHomework: [],
        reviewHomework: [],
      });

      expect(updated).toMatchObject({
        id: session.id,
        riskLevel: "high",
        status: "final",
      });
    });

    it("enqueues a session.finalized outbox event and marks pseudonymization pending when transitioning to final", async () => {
      const patientRow = await patientFactory.create();
      const patient = await sessionsRepository.findPatient(patientRow.id);
      const session = await sessionFactory.create({ patientId: patient.id, status: "draft" });

      await sessionsRepository.update({
        ...session,
        patient,
        sessionType: session.sessionType as Session["sessionType"],
        phase: session.phase as Session["phase"],
        riskLevel: session.riskLevel as Session["riskLevel"],
        interventions: session.interventions as unknown as string[],
        status: "final",
        givenHomework: [],
        reviewHomework: [],
      });

      const outboxRows = await getDb()
        .selectFrom("outbox")
        .selectAll()
        .where("processedAt", "is", null)
        .execute();
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]).toMatchObject({
        eventType: "session.finalized",
        payload: { sessionId: session.id },
      });

      const row = await getDb()
        .selectFrom("sessions")
        .select("pseudonymizationStatus")
        .where("id", "=", session.id)
        .executeTakeFirstOrThrow();
      expect(row.pseudonymizationStatus).toBe("pending");
    });

    it("does not enqueue a second outbox event when updating an already-final session", async () => {
      const patientRow = await patientFactory.create();
      const patient = await sessionsRepository.findPatient(patientRow.id);
      const session = await sessionFactory.create({ patientId: patient.id, status: "final" });

      await sessionsRepository.update({
        ...session,
        patient,
        sessionType: session.sessionType as Session["sessionType"],
        phase: session.phase as Session["phase"],
        interventions: session.interventions as unknown as string[],
        riskLevel: "high",
        status: "final",
        givenHomework: [],
        reviewHomework: [],
      });

      const outboxRows = await getDb().selectFrom("outbox").selectAll().execute();
      expect(outboxRows).toHaveLength(0);
    });
  });

  describe("#enqueuePseudonymizationIfMissing", () => {
    it("enqueues an outbox event and sets status pending for a session with no pseudonymization queued", async () => {
      const session = await sessionFactory.create({
        status: "final",
        pseudonymizationStatus: null,
      });

      await sessionsRepository.enqueuePseudonymizationIfMissing(session);

      const row = await getDb()
        .selectFrom("sessions")
        .select("pseudonymizationStatus")
        .where("id", "=", session.id)
        .executeTakeFirstOrThrow();
      expect(row.pseudonymizationStatus).toBe("pending");

      const outboxRows = await getDb()
        .selectFrom("outbox")
        .selectAll()
        .where("processedAt", "is", null)
        .execute();
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]).toMatchObject({
        eventType: "session.finalized",
        payload: { sessionId: session.id },
      });
    });

    it("does nothing when pseudonymization is already pending, done, or failed", async () => {
      const session = await sessionFactory.create({
        status: "final",
        pseudonymizationStatus: "done",
      });

      await sessionsRepository.enqueuePseudonymizationIfMissing(session);

      const outboxRows = await getDb().selectFrom("outbox").selectAll().execute();
      expect(outboxRows).toHaveLength(0);
    });
  });

  describe("#findPages", () => {
    it("returns the pages in order of their position", async () => {
      const session = await sessionFactory.create();
      const secondStrokes = [{ tool: "pen", width: 3, points: [[0.5, 0.5, 1]] }];
      const firstStrokes = [{ tool: "pen", width: 2, points: [[0.1, 0.2, 0.3]] }];
      await sessionPageFactory.create({ sessionId: session.id, position: 1, strokes: JSON.stringify(secondStrokes) });
      await sessionPageFactory.create({ sessionId: session.id, position: 0, strokes: JSON.stringify(firstStrokes) });

      const pages = await sessionsRepository.findPages(session);

      expect(pages).toEqual([{ strokes: firstStrokes }, { strokes: secondStrokes }]);
    });

    it("returns no pages for a session documented without handwriting", async () => {
      const session = await sessionFactory.create();

      expect(await sessionsRepository.findPages(session)).toEqual([]);
    });
  });

  describe("#replacePages", () => {
    it("replaces all pages of the session and leaves other sessions alone", async () => {
      const session = await sessionFactory.create();
      const otherSession = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });
      await sessionPageFactory.create({ sessionId: session.id, position: 1 });
      await sessionPageFactory.create({ sessionId: otherSession.id, position: 0 });
      const newPages = [{ strokes: [{ tool: "pen" as const, width: 2, points: [[0.3, 0.4, 0.5] as [number, number, number]] }] }];

      const pages = await sessionsRepository.replacePages(session, newPages);

      expect(pages).toEqual(newPages);
      expect(await sessionsRepository.findPages(otherSession)).toHaveLength(1);
    });

    it("removes all pages when given none", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });

      expect(await sessionsRepository.replacePages(session, [])).toEqual([]);
    });
  });

  describe("pageCount", () => {
    it("counts the session's pages on every read", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });
      await sessionPageFactory.create({ sessionId: session.id, position: 1 });

      const found = await sessionsRepository.find(session.id);
      const { rows } = await sessionsRepository.filter({ patientId: session.patientId });

      expect(found.pageCount).toBe(2);
      expect(rows[0].pageCount).toBe(2);
    });
  });

  describe("#end", () => {
    it("stores the line images per page in order, sets the transcription pending and enqueues session.ended", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });
      await sessionPageFactory.create({ sessionId: session.id, position: 1 });

      await sessionsRepository.end(session, [["bGluZTE=", "bGluZTI="], ["bGluZTM="]]);

      expect(await sessionsRepository.findLineImages(session)).toEqual([["bGluZTE=", "bGluZTI="], ["bGluZTM="]]);
      const found = await sessionsRepository.find(session.id);
      expect(found).toMatchObject({ transcriptionStatus: "pending", status: "draft" });
      const outboxRows = await getDb().selectFrom("outbox").selectAll().execute();
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]).toMatchObject({ eventType: "session.ended", payload: { sessionId: session.id } });
    });

    it("neither overwrites the images nor enqueues again when the session was already ended", async () => {
      const session = await sessionFactory.create({ transcriptionStatus: "done" });
      await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["Zmlyc3Q="]) });

      await sessionsRepository.end(session, [["c2Vjb25k"]]);

      expect(await sessionsRepository.findLineImages(session)).toEqual([["Zmlyc3Q="]]);
      const outboxRows = await getDb().selectFrom("outbox").selectAll().execute();
      expect(outboxRows).toHaveLength(0);
    });
  });

  describe("#softDelete", () => {
    it("sets deletedAt and hides the session from find and filter", async () => {
      const session = await sessionFactory.create();

      await sessionsRepository.softDelete(session);

      await expect(sessionsRepository.find(session.id)).rejects.toThrow();
      const { total } = await sessionsRepository.filter({
        patientId: session.patientId,
      });
      expect(total).toBe(0);
    });

    it("records a non-null deletedAt timestamp in the DB", async () => {
      const session = await sessionFactory.create();

      await sessionsRepository.softDelete(session);

      const row = await getDb()
        .selectFrom("sessions")
        .select("deletedAt")
        .where("id", "=", session.id)
        .executeTakeFirstOrThrow();
      expect(row.deletedAt).not.toBeNull();
    });
  });
});
