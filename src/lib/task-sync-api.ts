// The sync engine's server side: Supabase calls with a 10 s timeout. A request that never
// reached the server (offline, timeout) is `network` and retried quietly; anything else is
// reported as an error and also retried.
import { supabase } from '@/lib/supabase';
import type { ApiResult, SyncApi } from '@/lib/task-sync';
import { type Task, taskFromRow, type TaskRow } from '@/lib/tasks';

const TIMEOUT_MS = 10_000;
const COMPLETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** At or below the server's max_rows (1000 on hosted and local Supabase), so a short page means the end. */
const PAGE_SIZE = 500;
const COLUMNS = 'id, title, raw_input, due_date, due_time, priority, completed_at, deleted_at, captured_at, field_edited_at';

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
    const result = await withTimeout<TaskRow[]>((signal) =>
      supabase.rpc('apply_task_changes', { changes }).abortSignal(signal),
    );
    return result.ok ? { ok: true, data: (result.data ?? []).map(taskFromRow) } : result;
  },

  async fetchTasks(now) {
    const since = new Date(now.getTime() - COMPLETED_KEPT_MS).toISOString();
    const tasks: Task[] = [];
    // Paged in a stable order: the server caps each response (max_rows), and an unpaged
    // read past the cap would silently drop tasks from the snapshot.
    for (let from = 0; ; from += PAGE_SIZE) {
      const page = await withTimeout<TaskRow[]>((signal) =>
        supabase
          .from('tasks')
          .select(COLUMNS)
          // Deleted in the last 7 days stay in the snapshot (screens hide them) so an Undo
          // overlays them even after the delete has synced.
          .or(`deleted_at.is.null,deleted_at.gte.${since}`)
          .or(`completed_at.is.null,completed_at.gte.${since}`)
          .order('id')
          .range(from, from + PAGE_SIZE - 1)
          .abortSignal(signal),
      );
      if (!page.ok) return page;
      const rows = page.data ?? [];
      tasks.push(...rows.map(taskFromRow));
      if (rows.length < PAGE_SIZE) return { ok: true, data: tasks };
    }
  },
};
