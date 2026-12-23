// Earlier versions of a task's notes (S-15), read from public.task_note_versions on request: the
// texts replaced by later edits, edits that lost to a later one (a stale offline edit), and those
// an AI tool replaced. Not synced: online only; offline, on failure or when aborted it answers null.
import { supabase } from '@/lib/supabase';

const TIMEOUT_MS = 10_000;

export type NoteVersionSource = 'replaced' | 'lost_edit' | 'ai';

export type NoteVersion = { id: string; notes: string; source: NoteVersionSource; createdAt: string };

/** One row read leniently; null when it lacks an id, text, source or time. */
export function noteVersionOf(row: unknown): NoteVersion | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  const source = r.source;
  if (typeof r.id !== 'string' || typeof r.notes !== 'string' || r.notes === '') return null;
  if (source !== 'replaced' && source !== 'lost_edit' && source !== 'ai') return null;
  if (typeof r.created_at !== 'string' || Number.isNaN(Date.parse(r.created_at))) return null;
  return { id: r.id, notes: r.notes, source, createdAt: r.created_at };
}

/** How a version came about, for the list. */
export const VERSION_SOURCE_LABEL: Record<NoteVersionSource, string> = {
  replaced: 'Replaced by a later edit',
  lost_edit: 'Edit that arrived late, from another device',
  ai: 'Replaced by an AI tool',
};

/** The task's earlier note texts, newest first (the server keeps 20); null when offline or failed. */
export async function fetchNoteVersions(taskId: string, signal?: AbortSignal): Promise<NoteVersion[] | null> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, TIMEOUT_MS);
  try {
    if (signal?.aborted) return null;
    const { data, error } = await supabase
      .from('task_note_versions')
      .select('id, notes, source, created_at')
      .eq('task_id', taskId)
      .order('created_at', { ascending: false })
      .limit(20)
      .abortSignal(controller.signal);
    if (error || !Array.isArray(data) || controller.signal.aborted) return null;
    return data.map(noteVersionOf).filter((v): v is NoteVersion => v !== null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
