// Merging a suggested duplicate (S-16): public.merge_tasks and public.undo_merge, online only.
// The server does the whole merge in one transaction; the device then syncs to see it. The list
// of merges in AI activity is read here too (public.task_merges, last 30 days), not synced.
import { supabase } from '@/lib/supabase';

const TIMEOUT_MS = 15_000;
const LISTED_MS = 30 * 24 * 60 * 60 * 1000;

export const OFFLINE_MESSAGE = 'Merge needs a connection';

export type MergeResult = { mergeId: string; keptId: string; mergedId: string };

/** One merge as AI activity lists it. */
export type MergeRecord = { id: string; keptId: string; mergedId: string; mergedAt: string; undoneAt: string | null };

type RpcError = { code?: string; message?: string } | null;

/** The owner's words for a refused call: the server's own for "changed since" (55000). */
export function refusalText(error: RpcError, fallback: string): string {
  if (!error) return fallback;
  if (error.code === '55000' && error.message) return error.message;
  if (error.code === 'P0002') return 'This is no longer open';
  // fetch failed before reaching the server
  if (!error.code && /fetch|network|abort/i.test(error.message ?? '')) return OFFLINE_MESSAGE;
  return fallback;
}

/** A merge's result read leniently; null when the server's answer lacks the ids. */
export function mergeResultOf(data: unknown): MergeResult | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (typeof d.merge_id !== 'string' || typeof d.kept_id !== 'string' || typeof d.merged_id !== 'string') return null;
  return { mergeId: d.merge_id, keptId: d.kept_id, mergedId: d.merged_id };
}

/** One task_merges row read leniently; null when it lacks its ids or time. */
export function mergeRecordOf(row: unknown): MergeRecord | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.kept_id !== 'string' || typeof r.merged_id !== 'string') return null;
  if (typeof r.merged_at !== 'string' || Number.isNaN(Date.parse(r.merged_at))) return null;
  return { id: r.id, keptId: r.kept_id, mergedId: r.merged_id, mergedAt: r.merged_at, undoneAt: typeof r.undone_at === 'string' ? r.undone_at : null };
}

async function call<T>(fn: string, args: Record<string, string>, fallback: string, read: (data: unknown) => T | null): Promise<T | string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { data, error } = await supabase.rpc(fn, args).abortSignal(controller.signal);
    if (error) return refusalText(error, fallback);
    return read(data) ?? fallback;
  } catch {
    return OFFLINE_MESSAGE;
  } finally {
    clearTimeout(timer);
  }
}

/** Merges the duplicate a suggestion names: the result, or the owner's words for why not. */
export function mergeTasks(changeId: string): Promise<MergeResult | string> {
  return call('merge_tasks', { p_change: changeId }, "Couldn't merge. Try again.", mergeResultOf);
}

/** Undoes a merge: null when done, otherwise the owner's words for why not. */
export async function undoMerge(mergeId: string): Promise<string | null> {
  const result = await call('undo_merge', { p_merge: mergeId }, "Couldn't undo. Try again.", (data) => (data ? true : null));
  return result === true ? null : result;
}

/** The merges of the last 30 days, newest first; null when offline or failed. */
export async function fetchMerges(now: Date = new Date()): Promise<MergeRecord[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { data, error } = await supabase
      .from('task_merges')
      .select('id, kept_id, merged_id, merged_at, undone_at')
      .gte('merged_at', new Date(now.getTime() - LISTED_MS).toISOString())
      .order('merged_at', { ascending: false })
      .limit(50)
      .abortSignal(controller.signal);
    if (error || !Array.isArray(data)) return null;
    return data.map(mergeRecordOf).filter((m): m is MergeRecord => m !== null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
