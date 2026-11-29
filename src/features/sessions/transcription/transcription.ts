export const TRANSCRIPTION_SYSTEM_PROMPT = `Du transkribierst handschriftliche Notizen aus einer psychotherapeutischen Sitzung.

Du erhältst das Bild einer Seite. Gib den handgeschriebenen Text wörtlich wieder:
- Zeilenumbrüche und Aufzählungen wie geschrieben beibehalten
- Abkürzungen nicht ausschreiben (z.B. "Pat.", "KVT", "Hausaufg.")
- nichts korrigieren, ergänzen, umformulieren oder zusammenfassen
- unleserliche Wörter als [unleserlich] markieren
- Durchgestrichenes weglassen
- Ist die Seite leer, antworte mit einem leeren Text

Antworte NUR mit dem transkribierten Text, keine Erklärungen, keine Kommentare.`;

export function buildTranscriptionUserMessage(pageNumber: number, pageCount: number): string {
  return `Seite ${pageNumber} von ${pageCount}`;
}

/** Transcribed pages go into the notes as they are, or after a blank line below typed notes. */
export function mergeIntoNotes(clinicalNotes: string | null, transcription: string): string | null {
  if (!transcription) return clinicalNotes;
  if (!clinicalNotes) return transcription;
  return `${clinicalNotes}\n\n${transcription}`;
}
