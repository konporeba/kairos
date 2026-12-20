// Server calls for meeting notes (S-12): "Re-read meeting". Processing a pasted note right
// after it syncs is the sync engine's (src/lib/sync-api.ts processNote).
import { type RereadItem, rereadItemsOf } from '@/lib/meeting-notes';
import { supabase } from '@/lib/supabase';

/** One Claude read: well inside the function's 150 s. */
const REREAD_TIMEOUT_MS = 60_000;

/** The meeting's items again, each marked when it is already a task. Creates nothing. */
export async function rereadMeeting(noteId: string): Promise<{ items: RereadItem[] } | { error: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('meeting-notes', { body: { reread: noteId }, timeout: REREAD_TIMEOUT_MS });
    if (error) return { error: "Couldn't read the meeting again right now. Try again later." };
    return { items: rereadItemsOf(data) };
  } catch {
    return { error: "Can't reach the server. Try again when online." };
  }
}
