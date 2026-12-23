// A task's notes as AI prompt context (S-15): trimmed and cut to 2,000 characters, so a long note
// never crowds out the task itself. The AI reads notes; these features never write them.

/** The most note characters a prompt carries. */
export const NOTES_PROMPT_MAX = 2000;

/** The notes for a prompt, or null when there are none. */
export function promptNotes(notes: string | null | undefined): string | null {
  const text = (notes ?? '').trim();
  if (!text) return null;
  return text.length > NOTES_PROMPT_MAX ? `${text.slice(0, NOTES_PROMPT_MAX).trimEnd()}…` : text;
}

/** The prompt line(s) for the notes: "Notes:" then the text; none when there are no notes. */
export function notesLines(notes: string | null | undefined): string[] {
  const text = promptNotes(notes);
  return text ? [`Notes:\n${text}`] : [];
}
