// The sync engine's server side: Supabase calls with a 10 s timeout. A request that never
// reached the server (offline, timeout) is `network` and retried quietly; anything else is
// reported as an error and also retried.
import { ENTITIES, ENTITY_NAMES, type EntityRows } from '@/lib/entities';
import { supabase } from '@/lib/supabase';
import type { ApiResult, Fetched, SortOutcome, SyncApi } from '@/lib/sync-engine';
import type { ServerRow } from '@/lib/sync-model';

const TIMEOUT_MS = 10_000;
/** An AI sort waits on two providers (8 s each at most, run in parallel) for each task. */
const SORT_TIMEOUT_MS = 60_000;
/** Reading one pasted note is one Claude call. */
const PROCESS_TIMEOUT_MS = 60_000;
/** The ai-sort function accepts at most this many task ids per call. */
const SORT_BATCH = 50;
/** At or below the server's max_rows (1000 on hosted and local Supabase), so a short page means the end. */
const PAGE_SIZE = 500;
/**
 * Incremental fetches re-read this far before the cursor: updated_at is the writing
 * transaction's start time, so a row committed just after a fetch can carry an earlier stamp
 * than rows that fetch already saw.
 */
export const CURSOR_OVERLAP_MS = 5 * 60 * 1000;

type PostgrestLike<T> = PromiseLike<{ data: T | null; error: { message: string } | null; status: number }>;

async function withTimeout<T>(request: (signal: AbortSignal) => PostgrestLike<T>): Promise<ApiResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { data, error, status } = await request(controller.signal);
    if (error) return { ok: false, network: status === 0, status, message: error.message };
    return { ok: true, data: data as T };
  } catch (error) {
    return { ok: false, network: true, message: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

function newestOf(rows: ServerRow[]): string | null {
  let newest: string | null = null;
  for (const row of rows) {
    const at = row.updated_at;
    if (typeof at === 'string' && (newest === null || Date.parse(at) > Date.parse(newest))) newest = at;
  }
  return newest;
}

/** Rows after `row` in (updated_at, id) order, as a PostgREST `or` filter (values quoted). */
export function afterUpdated(row: ServerRow): string {
  const at = JSON.stringify(String(row.updated_at));
  const id = JSON.stringify(String(row.id));
  return `updated_at.gt.${at},and(updated_at.eq.${at},id.gt.${id})`;
}

/** read-photo waits on one vision call (45 s at most) and the apply; the sweep catches a dropped call. */
const READ_PHOTO_TIMEOUT_MS = 90_000;

export const supabaseSyncApi: SyncApi = {
  async hasSession(ownerId) {
    try {
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      // An expired access token offline yields no session: wait until a refresh succeeds,
      // so nothing is sent (or fetched) as anon.
      return !!session && session.user.id === ownerId && (session.expires_at ?? 0) * 1000 > Date.now();
    } catch {
      return false;
    }
  },

  async applyChanges(changes) {
    const result = await withTimeout<Record<string, ServerRow[]>>((signal) =>
      supabase.rpc('apply_changes', { changes }).abortSignal(signal),
    );
    if (!result.ok) return result;
    const data: Partial<EntityRows> = {};
    for (const entity of ENTITY_NAMES) {
      const raw = result.data?.[entity] ?? [];
      (data as Record<string, unknown[]>)[entity] = raw.map((row) => ENTITIES[entity].fromRow(row));
    }
    return { ok: true, data };
  },

  async fetchRows(entity, since, now) {
    const def = ENTITIES[entity];
    const from = since === null ? null : new Date(Date.parse(since) - CURSOR_OVERLAP_MS).toISOString();
    const raw: ServerRow[] = [];
    // Paged by key, not offset: each page continues after the last row read, so a row inserted
    // or updated while paging cannot shift the pages and be skipped. The server caps each
    // response (max_rows), and an unpaged read past the cap would silently drop rows.
    let last: ServerRow | null = null;
    for (;;) {
      const after = last;
      const page = await withTimeout<ServerRow[]>((signal) => {
        let query = supabase.from(def.table).select(def.columns);
        if (from === null) {
          for (const filter of def.fullFetchFilters(now)) query = query.or(filter);
          if (after) query = query.gt('id', after.id);
          query = query.order('id');
        } else {
          query = query.gte('updated_at', from);
          if (after) query = query.or(afterUpdated(after));
          query = query.order('updated_at').order('id');
        }
        return query.limit(PAGE_SIZE).abortSignal(signal) as unknown as PostgrestLike<ServerRow[]>;
      });
      if (!page.ok) return page;
      const rows = page.data ?? [];
      raw.push(...rows);
      if (rows.length < PAGE_SIZE) {
        const fetched: Fetched<EntityRows[typeof entity][number]> = { rows: raw.map((r) => def.fromRow(r)), newest: newestOf(raw) };
        return { ok: true, data: fetched };
      }
      last = rows[rows.length - 1];
    }
  },

  async sortNow(taskIds) {
    let sorted = 0;
    let failed = 0;
    let busy = 0;
    for (let i = 0; i < taskIds.length; i += SORT_BATCH) {
      const batch = taskIds.slice(i, i + SORT_BATCH);
      try {
        const { data, error } = await supabase.functions.invoke<{ claimed?: number; sorted?: number; failed?: number }>('ai-sort', {
          body: { taskIds: batch, force: true },
          timeout: SORT_TIMEOUT_MS,
        });
        if (error) return partial(sorted, failed, busy, "The AI couldn't sort right now. Try again later.");
        sorted += data?.sorted ?? 0;
        failed += data?.failed ?? 0;
        // Not claimed: another run holds them (review F8). Claimed but neither sorted nor
        // failed: handed back when the run ran out of time. Both are "try again shortly".
        busy += batch.length - (data?.sorted ?? 0) - (data?.failed ?? 0);
      } catch {
        return partial(sorted, failed, busy, "Can't reach the server. Try again when online.");
      }
    }
    return { ok: true, sorted, failed, busy: Math.max(busy, 0) };
  },

  async processNote(noteId) {
    try {
      const { error } = await supabase.functions.invoke('meeting-notes', { body: { process: noteId }, timeout: PROCESS_TIMEOUT_MS });
      return !error;
    } catch {
      return false;
    }
  },

  async readPhoto(attachmentId) {
    try {
      const { error } = await supabase.functions.invoke('read-photo', { body: { attachmentId }, timeout: READ_PHOTO_TIMEOUT_MS });
      return !error;
    } catch {
      return false;
    }
  },

  async sortTasks(taskIds) {
    let ran = false;
    for (let i = 0; i < taskIds.length; i += SORT_BATCH) {
      try {
        const { error } = await supabase.functions.invoke('ai-sort', {
          body: { taskIds: taskIds.slice(i, i + SORT_BATCH) },
          timeout: SORT_TIMEOUT_MS,
        });
        if (error) return ran;
        ran = true;
      } catch {
        return ran;
      }
    }
    return ran;
  },
};

/** A failure part-way through a batched sort still reports what the earlier batches did. */
function partial(sorted: number, failed: number, busy: number, message: string): SortOutcome {
  return sorted + failed > 0 ? { ok: true, sorted, failed: failed + 1, busy: Math.max(busy, 0) } : { ok: false, message };
}
