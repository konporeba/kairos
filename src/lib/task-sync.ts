// Sync engine: every edit is written to the device store first, then sent to the server's
// apply_task_changes; a change leaves the outbox only after the server confirmed it. After a
// successful send the snapshot is refetched. One sync runs at a time; failures keep
// everything queued and retry with back-off. A change the server rejects for its data is
// moved to a quarantine the owner sees (never dropped), so it cannot block the rest of the
// queue. No network or storage code here: both are injected, so the guarantees are unit-tested.
import { parseCapture, type TokenKind } from '@/lib/capture-parser';
import type { QuarantinedChange, TaskStore } from '@/lib/task-store-core';
import { applyChanges, type PendingTask, type Task, type TaskChange, type TaskFields } from '@/lib/tasks';
import { randomUuid } from '@/lib/uuid';

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; network: boolean; message: string; /** HTTP status when the server answered. */ status?: number };

/**
 * Statuses that mean "this server or session is not ready", not "this change is bad": retry,
 * don't quarantine. 402 is Supabase Free's over-quota restriction: every request fails until the
 * quota refills, so quarantining would park every capture.
 */
const TRANSIENT_STATUSES = new Set([401, 402, 403, 404, 408, 429]);

/** The server refused the data itself (e.g. a constraint), so resending it as-is fails forever. */
function isDataRejection(result: { network: boolean; status?: number }): boolean {
  const { status } = result;
  return !result.network && status !== undefined && status >= 400 && status < 500 && !TRANSIENT_STATUSES.has(status);
}

export type QuarantinedSummary = { changeId: string; taskId: string; title: string; isCapture: boolean; error: string };

export type SyncApi = {
  /** True when a usable (unexpired) session for this owner exists; false waits like offline. */
  hasSession(ownerId: string): Promise<boolean>;
  /** Applies the changes; resolves with the affected tasks as the server now has them. */
  applyChanges(changes: TaskChange[]): Promise<ApiResult<Task[]>>;
  /** Open tasks plus those completed in the last 7 days; deleted ones only from the last 7 days. */
  fetchTasks(now: Date): Promise<ApiResult<Task[]>>;
};

export type SyncState = 'idle' | 'syncing' | 'offline' | 'failing';

export type TaskSyncState = {
  loaded: boolean;
  tasks: PendingTask[];
  pendingCount: number;
  /** Edit time of the oldest unsynced change. */
  oldestPendingAt: string | null;
  syncState: SyncState;
  lastError: string | null;
  lastSyncedAt: string | null;
  /** Changes the server rejected; they wait for the owner's Retry or Discard. */
  quarantined: QuarantinedSummary[];
};

/** Back-off between retries while changes are pending: 5 s, 30 s, 2 min, then every 2 min. */
export const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

export type TaskSyncDeps = {
  ownerId: string;
  store: TaskStore;
  api: SyncApi;
  now?: () => Date;
  newId?: () => string;
};

export type TaskSync = ReturnType<typeof createTaskSync>;

export function createTaskSync({
  ownerId,
  store,
  api,
  now = () => new Date(),
  newId = () => randomUuid(),
}: TaskSyncDeps) {
  let snapshot: Task[] = [];
  let outbox: TaskChange[] = [];
  let quarantine: QuarantinedChange[] = [];
  let syncState: SyncState = 'idle';
  let lastError: string | null = null;
  let lastSyncedAt: string | null = null;
  let loaded = false;
  let stopped = false;

  let inFlight: Promise<void> | null = null;
  let rerun = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEditMs = 0;
  /** A refetch failed: retry it even when nothing is queued. */
  let needsRefetch = false;

  const listeners = new Set<() => void>();
  let state: TaskSyncState = compute();

  function compute(): TaskSyncState {
    return {
      loaded,
      tasks: applyChanges(snapshot, outbox),
      pendingCount: outbox.length,
      oldestPendingAt: outbox[0]?.edited_at ?? null,
      syncState,
      lastError,
      lastSyncedAt,
      quarantined: quarantine.map(({ change, error }) => {
        const isCapture = change.fields.title !== undefined && change.fields.captured_at !== undefined;
        const known = snapshot.find((t) => t.id === change.task_id);
        return {
          changeId: change.id,
          taskId: change.task_id,
          title: change.fields.title ?? known?.title ?? 'A task',
          isCapture,
          error,
        };
      }),
    };
  }

  function emit() {
    state = compute();
    for (const listener of listeners) listener();
  }

  const ready: Promise<void> = (async () => {
    try {
      const stored = await store.loadState(ownerId);
      snapshot = stored.snapshot;
      outbox = stored.outbox;
      quarantine = stored.quarantine;
      // Never stamp a new edit before one already queued, even if the clock moved back.
      for (const c of [...outbox, ...quarantine.map((q) => q.change)]) {
        lastEditMs = Math.max(lastEditMs, Date.parse(c.edited_at) || 0);
      }
      lastSyncedAt = stored.lastSyncedAt;
      lastError = stored.lastError;
      if (lastError) syncState = 'failing';
    } catch (error) {
      syncState = 'failing';
      lastError = `Can't read tasks stored on this device: ${messageOf(error)}`;
    } finally {
      loaded = true;
      emit();
    }
  })();

  /**
   * Device time of an edit: strictly increasing on this device, and later than the stamps on
   * the fields it changes, so a clock that moved back can't make the server or the overlay
   * ignore a real new edit. Call after `ready`.
   */
  function editTime(taskId?: string, fieldNames: string[] = []): string {
    let floor = lastEditMs;
    const task = taskId ? state.tasks.find((t) => t.id === taskId) : undefined;
    for (const name of fieldNames) {
      const stamp = task?.fieldEditedAt[name];
      if (stamp) floor = Math.max(floor, Date.parse(stamp) || 0);
    }
    const ms = Math.max(now().getTime(), floor + 1);
    lastEditMs = ms;
    return new Date(ms).toISOString();
  }

  /** Stamps and stores one edit. `fields` may depend on the edit time (e.g. completed_at). */
  async function enqueue(
    taskId: string,
    fields: TaskFields | ((editedAt: string) => TaskFields),
    names: string[] = typeof fields === 'function' ? [] : Object.keys(fields),
  ): Promise<void> {
    await ready;
    const editedAt = editTime(taskId, names);
    const change: TaskChange = {
      id: newId(),
      task_id: taskId,
      edited_at: editedAt,
      fields: typeof fields === 'function' ? fields(editedAt) : fields,
    };
    await store.appendChange(ownerId, change); // durable before it shows or syncs
    outbox = [...outbox, change];
    emit();
    void sync();
  }

  function clearRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function scheduleRetry() {
    clearRetry();
    if (stopped || (outbox.length === 0 && !needsRefetch)) return;
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void sync();
    }, delay);
  }

  async function fail(result: { network: boolean; message: string }) {
    if (result.network) {
      syncState = 'offline';
    } else {
      syncState = 'failing';
      lastError = result.message;
      await store.setSyncStatus(ownerId, { lastError }).catch(() => undefined);
    }
    emit();
    scheduleRetry();
  }

  /**
   * The server confirmed these changes. Its copy of the affected tasks goes into the snapshot
   * (stored first), and only then do the changes leave the outbox, so a task is never in
   * neither place, even if the refetch that follows fails.
   */
  async function confirmSent(changes: TaskChange[], rows: Task[]) {
    if (rows.length > 0) {
      const byId = new Map(snapshot.map((t) => [t.id, t]));
      for (const row of rows) byId.set(row.id, row);
      const merged = [...byId.values()];
      const at = now().toISOString();
      await store.saveSnapshot(ownerId, merged, at);
      snapshot = merged;
      lastSyncedAt = at;
    }
    const ids = changes.map((c) => c.id);
    await store.removeChanges(ownerId, ids);
    const drop = new Set(ids);
    outbox = outbox.filter((c) => !drop.has(c.id)); // keeps changes appended meanwhile
    emit();
  }

  /**
   * Sends a rejected batch one change at a time, in order. Accepted changes leave the outbox;
   * each refused one moves to the quarantine. Stops at the first network/transient failure
   * and returns it, leaving the rest queued.
   */
  async function sendOneByOne(batch: TaskChange[]): Promise<{ network: boolean; message: string } | null> {
    for (const change of batch) {
      if (stopped) return null;
      const result = await api.applyChanges([change]);
      if (result.ok) {
        await confirmSent([change], result.data ?? []);
      } else if (isDataRejection(result)) {
        const at = now().toISOString();
        await store.quarantineChange(ownerId, change.id, result.message, at);
        outbox = outbox.filter((c) => c.id !== change.id);
        quarantine = [...quarantine.filter((q) => q.change.id !== change.id), { change, error: result.message, at }];
        emit();
      } else {
        return result;
      }
    }
    return null;
  }

  async function runOnce(): Promise<void> {
    await ready;
    if (stopped) return;
    clearRetry();
    if (syncState !== 'failing') {
      syncState = 'syncing';
      emit();
    }
    try {
      if (!(await api.hasSession(ownerId))) {
        await fail({ network: true, message: 'Waiting for sign-in to refresh' });
        return;
      }
      if (stopped) return;

      const batch = outbox;
      if (batch.length > 0) {
        const sent = await api.applyChanges(batch);
        if (sent.ok) {
          await confirmSent(batch, sent.data ?? []);
        } else if (isDataRejection(sent)) {
          // The batch rolled back as a whole: find the change(s) the server refuses.
          const stuck = await sendOneByOne(batch);
          if (stuck) {
            await fail(stuck);
            return;
          }
        } else {
          await fail(sent);
          return;
        }
      }

      if (stopped) return;
      const fetched = await api.fetchTasks(now());
      if (stopped) return;
      if (!fetched.ok) {
        needsRefetch = true;
        await fail(fetched);
        return;
      }
      // Signed out (or the session ended) while fetching: the reply came as anon, so it is
      // empty by RLS and must never replace the owner's stored tasks.
      if (!(await api.hasSession(ownerId)) || stopped) {
        if (!stopped) await fail({ network: true, message: 'Waiting for sign-in to refresh' });
        return;
      }
      needsRefetch = false;
      const syncedAt = now().toISOString();
      await store.saveSnapshot(ownerId, fetched.data, syncedAt);
      snapshot = fetched.data;
      lastSyncedAt = syncedAt;
      lastError = null;
      syncState = 'idle';
      attempt = 0;
      emit();
      if (outbox.length > 0) rerun = true;
    } catch (error) {
      await fail({ network: false, message: messageOf(error) });
    }
  }

  /** Sends pending changes and refetches. Concurrent calls share the run; one more follows if asked. */
  function sync(): Promise<void> {
    if (inFlight) {
      rerun = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        rerun = false;
        await runOnce();
      } while (rerun && !stopped && syncState === 'idle');
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready,
    sync,
    /** Retry now: rejected changes go back to the front of the queue, and the back-off restarts. */
    async retry() {
      await ready;
      if (quarantine.length > 0) {
        await store.releaseQuarantine(ownerId);
        const queued = new Set(outbox.map((c) => c.id));
        outbox = [...quarantine.map((q) => q.change).filter((c) => !queued.has(c.id)), ...outbox];
        quarantine = [];
        emit();
      }
      attempt = 0;
      return sync();
    },
    /** Deletes a rejected change from this device for good (the owner chose Discard). */
    async discard(changeId: string) {
      await ready;
      await store.discardQuarantined(ownerId, changeId);
      quarantine = quarantine.filter((q) => q.change.id !== changeId);
      emit();
    },
    stop() {
      stopped = true;
      clearRetry();
    },

    /** Saves a one-line capture. Resolves with the task id once stored on the device, or null for blank input. */
    async capture(text: string, ignored: TokenKind[] = []): Promise<string | null> {
      if (!text.trim()) return null;
      const taskId = newId();
      await enqueue(taskId, (editedAt) => {
        const parsed = parseCapture(text, new Date(editedAt), ignored);
        return {
          title: parsed.title,
          raw_input: parsed.rawInput,
          due_date: parsed.dueDate,
          due_time: parsed.dueTime,
          priority: parsed.priority,
          captured_at: editedAt,
        };
      });
      return taskId;
    },
    update: (id: string, fields: TaskFields) => enqueue(id, fields),
    complete: (id: string, done: boolean) =>
      enqueue(id, (editedAt) => ({ completed_at: done ? editedAt : null }), ['completed_at']),
    remove: (id: string) => enqueue(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']),
    restore: (id: string) => enqueue(id, { deleted_at: null }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
