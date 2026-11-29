import { OutboxHandler } from "@/shared/outbox/handler";
import { pseudonymizeSession } from "./pseudonymization/pseudonymizer";
import { transcribeSession } from "./transcription/transcriber";

export const sessionFinalizedHandler: OutboxHandler = {
  eventType: "session.finalized",
  handle(payload) {
    const { sessionId } = payload as { sessionId: number };
    return pseudonymizeSession(sessionId);
  },
};

export const sessionEndedHandler: OutboxHandler = {
  eventType: "session.ended",
  handle(payload) {
    const { sessionId } = payload as { sessionId: number };
    return transcribeSession(sessionId);
  },
};
