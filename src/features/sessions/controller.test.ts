import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { patientFactory } from "factories/patients";
import { sessionFactory } from "factories/sessions";
import { sessionPageFactory } from "factories/sessionPages";
import { getDb } from "@/initialize";
import { MAX_BODY_SIZE } from "@/shared/orpc/module";
import { createFeatureApp } from "@/shared/testing/featureApp";
import { SessionsModule } from "./module";

describe("SessionsController", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createFeatureApp(SessionsModule);
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /sessions filters sessions by patient", async () => {
    const session = await sessionFactory.create();
    await sessionFactory.create();

    const response = await request(app.getHttpServer()).get(
      `/api/sessions?patientId=${session.patientId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(1);
    expect(response.body.rows[0].id).toBe(session.id);
  });

  it("POST /patients/:patientId/sessions creates a draft session", async () => {
    const patient = await patientFactory.create();

    const response = await request(app.getHttpServer()).post(`/api/patients/${patient.id}/sessions`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: "draft", patient: { id: patient.id } });
  });

  it("PATCH /sessions/:id updates only the given fields", async () => {
    const session = await sessionFactory.create({ clinicalNotes: "vorher" });

    const response = await request(app.getHttpServer())
      .patch(`/api/sessions/${session.id}`)
      .send({ clinicalNotes: "nachher" });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ clinicalNotes: "nachher", sessionNumber: session.sessionNumber });
  });

  describe("pages", () => {
    const pages = [
      { strokes: [{ tool: "pen", width: 2, points: [[0.1, 0.1, 0.4], [0.2, 0.2, 0.6]] }] },
      { strokes: [{ tool: "pen", width: 3, points: [[0.5, 0.5, 1]] }] },
    ];

    it("PUT /sessions/:id/pages saves the pages in order and GET returns them", async () => {
      const session = await sessionFactory.create();

      const saved = await request(app.getHttpServer()).put(`/api/sessions/${session.id}/pages`).send({ pages });
      const found = await request(app.getHttpServer()).get(`/api/sessions/${session.id}/pages`);

      expect(saved.status).toBe(200);
      expect(found.body).toEqual(pages);
    });

    it("PUT /sessions/:id/pages rejects a final session and keeps its pages", async () => {
      const session = await sessionFactory.create({ status: "final" });
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });

      const response = await request(app.getHttpServer()).put(`/api/sessions/${session.id}/pages`).send({ pages });
      const found = await request(app.getHttpServer()).get(`/api/sessions/${session.id}/pages`);

      expect(response.status).toBe(409);
      expect(found.body).toHaveLength(1);
    });

    it.each(["pending", "done"] as const)(
      "PUT /sessions/:id/pages rejects a session whose transcription is %s",
      async (transcriptionStatus) => {
        const session = await sessionFactory.create({ transcriptionStatus });

        const response = await request(app.getHttpServer()).put(`/api/sessions/${session.id}/pages`).send({ pages });

        expect(response.status).toBe(409);
      },
    );

    it("PUT /sessions/:id/pages rejects points outside the page", async () => {
      const session = await sessionFactory.create();
      const outside = [{ strokes: [{ tool: "pen", width: 2, points: [[1.5, 0.1, 0.4]] }] }];

      const response = await request(app.getHttpServer())
        .put(`/api/sessions/${session.id}/pages`)
        .send({ pages: outside });

      expect(response.status).toBe(400);
    });
  });

  describe("POST /sessions/:id/end", () => {
    it("queues a draft with handwritten pages for transcription and keeps it a draft", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });
      await sessionPageFactory.create({ sessionId: session.id, position: 1 });

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [{ lines: ["bGluZTE=", "bGluZTI="] }, { lines: ["bGluZTM="] }] });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ status: "draft", transcriptionStatus: "pending", pageCount: 2 });
      const events = await getDb().selectFrom("outbox").selectAll().execute();
      expect(events).toHaveLength(1);
    });

    it.each(["pending", "done"] as const)("does not queue again when the transcription is %s", async (transcriptionStatus) => {
      const session = await sessionFactory.create({ transcriptionStatus });
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [{ lines: ["bGluZTE="] }] });

      expect(response.status).toBe(200);
      expect(response.body.transcriptionStatus).toBe(transcriptionStatus);
      const events = await getDb().selectFrom("outbox").selectAll().execute();
      expect(events).toHaveLength(0);
    });

    it("rejects a final session", async () => {
      const session = await sessionFactory.create({ status: "final" });
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [{ lines: ["bGluZTE="] }] });

      expect(response.status).toBe(409);
    });

    it("queues nothing for a session without handwriting", async () => {
      const session = await sessionFactory.create();

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [] });

      expect(response.status).toBe(200);
      expect(response.body.transcriptionStatus).toBeNull();
      const events = await getDb().selectFrom("outbox").selectAll().execute();
      expect(events).toHaveLength(0);
    });

    it("rejects line images for fewer pages than were written", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });
      await sessionPageFactory.create({ sessionId: session.id, position: 1 });

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [{ lines: ["bGluZTE="] }] });

      expect(response.status).toBe(409);
    });

    it("accepts ten pages of five line images (about 300 KB per page)", async () => {
      const session = await sessionFactory.create();
      const lineImage = Buffer.alloc(45_000, 7).toString("base64");
      const pages = Array.from({ length: 10 }, () => ({ lines: Array.from({ length: 5 }, () => lineImage) }));
      for (const position of pages.keys()) {
        await sessionPageFactory.create({ sessionId: session.id, position });
      }

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages });

      expect(response.status).toBe(200);
      expect(response.body.transcriptionStatus).toBe("pending");
    });

    it("rejects a page without lines", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });

      const response = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [{ lines: [] }] });

      expect(response.status).toBe(400);
    });

    it("rejects a body larger than the request limit", async () => {
      const session = await sessionFactory.create();
      await sessionPageFactory.create({ sessionId: session.id, position: 0 });
      const tooLarge = Buffer.alloc(MAX_BODY_SIZE, 7).toString("base64");

      // The server answers 413 and closes the connection, often before the client has finished
      // sending, so the client may see the reset instead of the response.
      const outcome = await request(app.getHttpServer())
        .post(`/api/sessions/${session.id}/end`)
        .send({ pages: [{ lines: [tooLarge] }] })
        .then((response) => response.status)
        .catch((error: NodeJS.ErrnoException) => error.code);
      const found = await request(app.getHttpServer()).get(`/api/sessions/${session.id}`);

      expect([413, "ECONNRESET", "EPIPE"]).toContain(outcome);
      expect(found.body.transcriptionStatus).toBeNull();
    });
  });

  describe("PATCH /sessions/:id while the handwriting is transcribed", () => {
    it.each(["pending", "failed"] as const)("rejects changed notes when the transcription is %s", async (transcriptionStatus) => {
      const session = await sessionFactory.create({ transcriptionStatus, clinicalNotes: null });

      const response = await request(app.getHttpServer())
        .patch(`/api/sessions/${session.id}`)
        .send({ clinicalNotes: "getippt", moodEnd: 6 });
      const found = await request(app.getHttpServer()).get(`/api/sessions/${session.id}`);

      expect(response.status).toBe(409);
      expect(found.body).toMatchObject({ clinicalNotes: null, moodEnd: null });
    });

    it("accepts an autosave that resends the unchanged notes", async () => {
      const session = await sessionFactory.create({ transcriptionStatus: "pending", clinicalNotes: "Vorgespräch" });

      const response = await request(app.getHttpServer())
        .patch(`/api/sessions/${session.id}`)
        .send({ clinicalNotes: "Vorgespräch", moodEnd: 6 });

      expect(response.status).toBe(200);
      expect(response.body.moodEnd).toBe(6);
    });

    it("stores changes to other fields", async () => {
      const session = await sessionFactory.create({ transcriptionStatus: "pending" });

      const response = await request(app.getHttpServer())
        .patch(`/api/sessions/${session.id}`)
        .send({ nextSessionPlan: "Exposition planen" });

      expect(response.status).toBe(200);
      expect(response.body.nextSessionPlan).toBe("Exposition planen");
    });

    it("rejects finalizing and keeps the session a draft", async () => {
      const session = await sessionFactory.create({ transcriptionStatus: "pending" });

      const response = await request(app.getHttpServer())
        .patch(`/api/sessions/${session.id}`)
        .send({ status: "final" });
      const found = await request(app.getHttpServer()).get(`/api/sessions/${session.id}`);

      expect(response.status).toBe(409);
      expect(found.body.status).toBe("draft");
    });

    it("allows finalizing once the transcription is done", async () => {
      const session = await sessionFactory.create({ transcriptionStatus: "done" });

      const response = await request(app.getHttpServer())
        .patch(`/api/sessions/${session.id}`)
        .send({ status: "final" });

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("final");
    });
  });
});
