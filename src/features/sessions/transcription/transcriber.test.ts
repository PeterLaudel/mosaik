import { getDb } from "@/initialize";
import { generateText } from "@/shared/ollama/client";
import { sessionFactory } from "factories/sessions";
import { sessionPageFactory } from "factories/sessionPages";
import { transcribeSession } from "./transcriber";

jest.mock("@/shared/ollama/client", () => ({
  generateText: jest.fn(),
}));

const mockedGenerateText = generateText as jest.MockedFunction<typeof generateText>;

function findSessionRow(sessionId: number) {
  return getDb()
    .selectFrom("sessions")
    .select(["clinicalNotes", "transcription", "transcriptionStatus", "moodEnd"])
    .where("id", "=", sessionId)
    .executeTakeFirstOrThrow();
}

describe("transcribeSession", () => {
  beforeEach(() => {
    mockedGenerateText.mockReset();
  });

  it("reads each line separately and joins lines with a line break and pages with a blank line", async () => {
    const texts: Record<string, string> = {
      bGluZTE: "Pat. berichtet über Schlafprobleme",
      bGluZTI: "seit 2 Wochen",
      bGluZTM: "HA: Schlaftagebuch",
    };
    mockedGenerateText.mockImplementation(({ images }) => Promise.resolve(texts[images![0]]));
    const session = await sessionFactory.create({ transcriptionStatus: "pending", clinicalNotes: null });
    await sessionPageFactory.create({ sessionId: session.id, position: 1, lineImages: JSON.stringify(["bGluZTM"]) });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["bGluZTE", "bGluZTI"]) });

    await transcribeSession(session.id);

    const expected = "Pat. berichtet über Schlafprobleme\nseit 2 Wochen\n\nHA: Schlaftagebuch";
    const row = await findSessionRow(session.id);
    expect(row).toMatchObject({ transcriptionStatus: "done", transcription: expected, clinicalNotes: expected });
  });

  it("sends each line as one image to the vision model, in reading order", async () => {
    mockedGenerateText.mockResolvedValue("Text");
    const session = await sessionFactory.create({ transcriptionStatus: "pending" });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["bGluZTE", "bGluZTI"]) });

    await transcribeSession(session.id);

    const model = process.env.OLLAMA_VISION_MODEL || "qwen2.5vl";
    expect(mockedGenerateText.mock.calls.map(([request]) => request.images)).toEqual([["bGluZTE"], ["bGluZTI"]]);
    expect(mockedGenerateText).toHaveBeenCalledWith(expect.objectContaining({ model }));
  });

  it("appends the text after a blank line to notes that were typed before", async () => {
    mockedGenerateText.mockResolvedValue("Pat. berichtet über Schlafprobleme");
    const session = await sessionFactory.create({ transcriptionStatus: "pending", clinicalNotes: "Vorgespräch Telefon" });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["c2VpdGUx"]) });

    await transcribeSession(session.id);

    const row = await findSessionRow(session.id);
    expect(row.clinicalNotes).toBe("Vorgespräch Telefon\n\nPat. berichtet über Schlafprobleme");
    expect(row.transcription).toBe("Pat. berichtet über Schlafprobleme");
  });

  it("keeps changes the therapist made to other fields while it ran", async () => {
    const session = await sessionFactory.create({ transcriptionStatus: "pending", moodEnd: null });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["c2VpdGUx"]) });
    mockedGenerateText.mockImplementation(async () => {
      await getDb().updateTable("sessions").set({ moodEnd: 7 }).where("id", "=", session.id).execute();
      return "Text";
    });

    await transcribeSession(session.id);

    const row = await findSessionRow(session.id);
    expect(row.moodEnd).toBe(7);
  });

  it("sets the status to failed, keeps the notes and rethrows when the model fails", async () => {
    mockedGenerateText.mockRejectedValue(new Error("Ollama unavailable"));
    const session = await sessionFactory.create({ transcriptionStatus: "pending", clinicalNotes: "Vorgespräch" });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["c2VpdGUx"]) });

    await expect(transcribeSession(session.id)).rejects.toThrow("Ollama unavailable");

    const row = await findSessionRow(session.id);
    expect(row).toMatchObject({ transcriptionStatus: "failed", clinicalNotes: "Vorgespräch", transcription: null });
  });

  it("does nothing when the session was already transcribed", async () => {
    const session = await sessionFactory.create({ transcriptionStatus: "done", clinicalNotes: "Text" });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["c2VpdGUx"]) });

    await transcribeSession(session.id);

    expect(mockedGenerateText).not.toHaveBeenCalled();
    expect((await findSessionRow(session.id)).clinicalNotes).toBe("Text");
  });
});
