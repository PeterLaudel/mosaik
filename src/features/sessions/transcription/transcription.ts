export const TRANSCRIPTION_SYSTEM_PROMPT = `Du transkribierst handschriftliche Notizen aus einer psychotherapeutischen Sitzung.

Du erhältst das Bild einer einzelnen handgeschriebenen Zeile. Gib ihren Text wörtlich als eine Zeile wieder:
- Abkürzungen nicht ausschreiben (z.B. "Pat.", "KVT", "Hausaufg.")
- nichts korrigieren, ergänzen, umformulieren oder zusammenfassen
- unleserliche Wörter als [unleserlich] markieren
- Durchgestrichenes weglassen
- Zahlen, Brüche und Skalenwerte (z.B. "4/10") genau so wiedergeben, wie sie dastehen
- Ist die Zeile leer, antworte mit einem leeren Text

Antworte NUR mit dem transkribierten Text, keine Erklärungen, keine Kommentare.`;

export function buildTranscriptionUserMessage(pageNumber: number, lineNumber: number): string {
  return `Seite ${pageNumber}, Zeile ${lineNumber}`;
}

/** Transcribed pages go into the notes as they are, or after a blank line below typed notes. */
export function mergeIntoNotes(clinicalNotes: string | null, transcription: string): string | null {
  if (!transcription) return clinicalNotes;
  if (!clinicalNotes) return transcription;
  return `${clinicalNotes}\n\n${transcription}`;
}
