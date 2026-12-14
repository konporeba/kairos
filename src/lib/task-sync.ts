// Sync engine: every edit is written to the device store first, then sent to the server's
// apply_task_changes; a change leaves the outbox only after the server confirmed it. After a
// successful send the snapshot is refetched. One sync runs at a time; failures keep
// everything queued and retry with back-off. No network or storage code here: both are
// injected, so the guarantees are unit-tested.
import { parseCapture, type TokenKind } from '@/lib/capture-parser';
import type { TaskStore } from '@/lib/task-store-core';
import { applyChanges, type PendingTask, type Task, type TaskChange, type TaskFields } from '@/lib/tasks';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; network: boolean; message: string };

export type SyncApi = {
  /** True when a usable (unexpired) session for this owner exists; false waits like offline. */
  hasSession(ownerId: string): Promise<boolean>;
  applyChanges(changes: TaskChange[]): Promise<ApiResult<unknown>>;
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
  newId = () => crypto.randomUUID(),
}: TaskSyncDeps) {
  let snapshot: Task[] = [];
  let outbox: TaskChange[] = [];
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

  /** Device time of an edit, strictly increasing so two quick edits never tie. */
  function editTime(): string {
    const ms = Math.max(now().getTime(), lastEditMs + 1);
    lastEditMs = ms;
    return new Date(ms).toISOString();
  }

  async function enqueue(taskId: string, fields: TaskFields, editedAt = editTime()): Promise<void> {
    await ready;
    const change: TaskChange = { id: newId(), task_id: taskId, edited_at: editedAt, fields };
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
    if (stopped || outbox.length === 0) return;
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

      const batch = outbox;
      if (batch.length > 0) {
        const sent = await api.applyChanges(batch);
        if (!sent.ok) {
          await fail(sent);
          return;
        }
        const ids = batch.map((c) => c.id);
        await store.removeChanges(ownerId, ids);
        const drop = new Set(ids);
        outbox = outbox.filter((c) => !drop.has(c.id)); // keeps changes appended meanwhile
        emit();
      }

      const fetched = await api.fetchTasks(now());
      if (!fetched.ok) {
        await fail(fetched);
        return;
      }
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
    /** Retry now, restarting the back-off. */
    retry() {
      attempt = 0;
      return sync();
    },
    stop() {
      stopped = true;
      clearRetry();
    },

    /** Saves a one-line capture. Resolves with the task id once stored on the device, or null for blank input. */
    async capture(text: string, ignored: TokenKind[] = []): Promise<string | null> {
      if (!text.trim()) return null;
      const editedAt = editTime();
      const parsed = parseCapture(text, new Date(editedAt), ignored);
      const taskId = newId();
      await enqueue(
        taskId,
        {
          title: parsed.title,
          raw_input: parsed.rawInput,
          due_date: parsed.dueDate,
          due_time: parsed.dueTime,
          priority: parsed.priority,
          captured_at: editedAt,
        },
        editedAt,
      );
      return taskId;
    },
    update: (id: string, fields: TaskFields) => enqueue(id, fields),
    complete: (id: string, done: boolean) => {
      const editedAt = editTime();
      return enqueue(id, { completed_at: done ? editedAt : null }, editedAt);
    },
    remove: (id: string) => {
      const editedAt = editTime();
      return enqueue(id, { deleted_at: editedAt }, editedAt);
    },
    restore: (id: string) => enqueue(id, { deleted_at: null }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
