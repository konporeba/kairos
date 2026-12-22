// The server's half of task search (S-23): tasks completed longer ago than the device keeps,
// from public.search_completed_tasks. Online only: offline, on failure or when aborted it answers
// null, and the screen says older tasks couldn't be searched. Not cached: each query is new.
import { supabase } from '@/lib/supabase';

const TIMEOUT_MS = 10_000;

/** The server's cap on older results; a full page means there may be more. */
export const OLDER_LIMIT = 50;

/** An older completed task, as its read-only result row shows it. */
export type OlderHit = {
  id: string;
  title: string;
  completedAt: string;
  parentTitle: string | null;
  listName: string | null;
  tagNames: string[];
};

const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

/** One row read leniently; null when it lacks an id, title or completion time. */
export function olderHitOf(row: unknown): OlderHit | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  const id = text(r.id);
  const title = typeof r.title === 'string' ? r.title : null;
  const completedAt = text(r.completed_at);
  if (!id || title === null || !completedAt || Number.isNaN(Date.parse(completedAt))) return null;
  return {
    id,
    title,
    completedAt,
    parentTitle: text(r.parent_title),
    listName: text(r.list_name),
    tagNames: Array.isArray(r.tag_names) ? r.tag_names.filter((n): n is string => typeof n === 'string' && n.length > 0) : [],
  };
}

/** Older completed tasks matching `query`, title hits first; null when offline, failed or aborted. */
export async function searchOlderCompleted(query: string, signal?: AbortSignal): Promise<OlderHit[] | null> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, TIMEOUT_MS);
  try {
    if (signal?.aborted) return null;
    const { data, error } = await supabase
      .rpc('search_completed_tasks', { p_query: query, p_limit: OLDER_LIMIT })
      .abortSignal(controller.signal);
    if (error || !Array.isArray(data) || controller.signal.aborted) return null;
    return data.map(olderHitOf).filter((h): h is OlderHit => h !== null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
