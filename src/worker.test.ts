import { getDb } from "@/initialize";
import { OutboxRepository } from "@/shared/outbox/repository";
import { pollOutbox } from "./worker";
import { pseudonymizeSession } from "@/features/sessions/pseudonymization/pseudonymizer";
import { generateText } from "@/shared/ollama/client";
import { sessionFactory } from "factories/sessions";
import { sessionPageFactory } from "factories/sessionPages";

jest.mock("@/features/sessions/pseudonymization/pseudonymizer", () => ({
  pseudonymizeSession: jest.fn(),
}));

jest.mock("@/shared/ollama/client", () => ({
  generateText: jest.fn(),
}));

const mockedPseudonymizeSession = pseudonymizeSession as jest.MockedFunction<typeof pseudonymizeSession>;
const mockedGenerateText = generateText as jest.MockedFunction<typeof generateText>;

describe("pollOutbox", () => {
  let outboxRepository: OutboxRepository;

  beforeEach(() => {
    mockedPseudonymizeSession.mockReset();
    outboxRepository = new OutboxRepository(getDb());
  });

  it("processes unprocessed session.finalized events and marks them processed", async () => {
    mockedPseudonymizeSession.mockResolvedValue(undefined);
    await outboxRepository.enqueue({ eventType: "session.finalized", payload: { sessionId: 7 } });

    await pollOutbox(outboxRepository);

    expect(mockedPseudonymizeSession).toHaveBeenCalledWith(7);
    expect(await outboxRepository.fetchUnprocessed()).toHaveLength(0);
  });

  it("leaves the event unprocessed for retry when handling it throws", async () => {
    mockedPseudonymizeSession.mockRejectedValue(new Error("Ollama unavailable"));
    await outboxRepository.enqueue({ eventType: "session.finalized", payload: { sessionId: 7 } });

    await pollOutbox(outboxRepository);

    expect(await outboxRepository.fetchUnprocessed()).toHaveLength(1);
  });

  it("retries a failed transcription on a later poll once the vision model is reachable", async () => {
    const session = await sessionFactory.create({ transcriptionStatus: "pending", clinicalNotes: null });
    await sessionPageFactory.create({ sessionId: session.id, position: 0, lineImages: JSON.stringify(["c2VpdGUx"]) });
    await outboxRepository.enqueue({ eventType: "session.ended", payload: { sessionId: session.id } });
    const findSession = () =>
      getDb()
        .selectFrom("sessions")
        .select(["clinicalNotes", "transcriptionStatus"])
        .where("id", "=", session.id)
        .executeTakeFirstOrThrow();

    mockedGenerateText.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    await pollOutbox(outboxRepository);

    expect(await findSession()).toEqual({ clinicalNotes: null, transcriptionStatus: "failed" });
    expect(await outboxRepository.fetchUnprocessed()).toHaveLength(1);

    mockedGenerateText.mockResolvedValueOnce("Pat. berichtet über Schlafprobleme");
    await pollOutbox(outboxRepository);

    expect(await findSession()).toEqual({
      clinicalNotes: "Pat. berichtet über Schlafprobleme",
      transcriptionStatus: "done",
    });
    expect(await outboxRepository.fetchUnprocessed()).toHaveLength(0);
  });
});
