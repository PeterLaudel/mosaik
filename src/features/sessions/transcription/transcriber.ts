import { getDb } from "@/initialize";
import { ollamaVisionModel } from "@/environment";
import { generateText } from "@/shared/ollama/client";
import { SessionsRepository } from "../repository";
import { TRANSCRIPTION_SYSTEM_PROMPT, buildTranscriptionUserMessage } from "./transcription";

/**
 * Reads the handwritten pages of an ended session with the local vision model and puts the
 * text into its clinical notes. The page images are not pseudonymized (handwriting can only be
 * pseudonymized once it is read), so they go only to the local Ollama model.
 */
export async function transcribeSession(sessionId: number): Promise<void> {
  const database = getDb();
  const sessionsRepository = new SessionsRepository(database);
  const session = await sessionsRepository.find(sessionId);
  // A retry after the text was already stored must not append it a second time.
  if (session.transcriptionStatus === "done") return;

  try {
    const lineImages = await sessionsRepository.findLineImages(session);
    const model = ollamaVisionModel();
    const pageTexts: string[] = [];

    // One line per request, one at a time: a single line is read more reliably than a whole
    // page, the line breaks come from the layout, and the local model runs on the practice's
    // own hardware.
    for (const [pageIndex, lines] of lineImages.entries()) {
      const lineTexts: string[] = [];
      for (const [lineIndex, image] of lines.entries()) {
        const user = buildTranscriptionUserMessage(pageIndex + 1, lineIndex + 1);
        const text = await generateText({ system: TRANSCRIPTION_SYSTEM_PROMPT, user, images: [image], model });
        lineTexts.push(text);
      }
      pageTexts.push(lineTexts.filter(Boolean).join("\n"));
    }

    const transcription = pageTexts.filter(Boolean).join("\n\n");
    await sessionsRepository.completeTranscription(session, transcription);
  } catch (error) {
    await sessionsRepository.failTranscription(session);
    throw error;
  }
}
