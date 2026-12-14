// Durable per-owner task state on the device: the last server snapshot, the outbox of
// changes not yet confirmed by the server, and the sync status. Platform files supply the
// key-value backend (IndexedDB on web, SQLite on native); this core is shared and tested
// with an in-memory backend. Every write goes through one serialized queue so two quick
// captures can never overwrite each other's outbox.
import type { Task, TaskChange } from '@/lib/tasks';

export type KeyValue = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
};

export type StoredState = {
  snapshot: Task[];
  outbox: TaskChange[];
  lastSyncedAt: string | null;
  lastError: string | null;
};

export type TaskStore = {
  loadState(ownerId: string): Promise<StoredState>;
  saveSnapshot(ownerId: string, snapshot: Task[], syncedAt: string): Promise<void>;
  appendChange(ownerId: string, change: TaskChange): Promise<void>;
  /** Removes only the given change ids; changes appended meanwhile stay. */
  removeChanges(ownerId: string, ids: string[]): Promise<void>;
  setSyncStatus(ownerId: string, status: { lastError: string | null }): Promise<void>;
  /** Number of changes waiting to sync for this owner. */
  hasPending(ownerId: string): Promise<number>;
};

type Meta = { lastSyncedAt: string | null; lastError: string | null };

const key = (ownerId: string, name: 'snapshot' | 'outbox' | 'meta') => `kairos.tasks.${ownerId}.${name}`;

export function createTaskStore(kv: KeyValue): TaskStore {
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs after every earlier write; a failed write rejects its caller but not the queue. */
  function serialized<T>(write: () => Promise<T>): Promise<T> {
    const run = queue.then(write, write);
    queue = run.catch(() => undefined);
    return run;
  }

  const readOutbox = async (ownerId: string) => ((await kv.get(key(ownerId, 'outbox'))) as TaskChange[] | undefined) ?? [];
  const readMeta = async (ownerId: string): Promise<Meta> =>
    ((await kv.get(key(ownerId, 'meta'))) as Meta | undefined) ?? { lastSyncedAt: null, lastError: null };

  return {
    // Reads wait for queued writes so they never see a half-applied state.
    loadState: (ownerId) =>
      serialized(async () => {
        const [snapshot, outbox, meta] = await Promise.all([
          kv.get(key(ownerId, 'snapshot')) as Promise<Task[] | undefined>,
          readOutbox(ownerId),
          readMeta(ownerId),
        ]);
        return { snapshot: snapshot ?? [], outbox, ...meta };
      }),

    saveSnapshot: (ownerId, snapshot, syncedAt) =>
      serialized(async () => {
        await kv.set(key(ownerId, 'snapshot'), snapshot);
        await kv.set(key(ownerId, 'meta'), { lastSyncedAt: syncedAt, lastError: null } satisfies Meta);
      }),

    appendChange: (ownerId, change) =>
      serialized(async () => {
        const outbox = await readOutbox(ownerId);
        await kv.set(key(ownerId, 'outbox'), [...outbox, change]);
      }),

    removeChanges: (ownerId, ids) =>
      serialized(async () => {
        const drop = new Set(ids);
        const outbox = await readOutbox(ownerId);
        await kv.set(
          key(ownerId, 'outbox'),
          outbox.filter((c) => !drop.has(c.id)),
        );
      }),

    setSyncStatus: (ownerId, { lastError }) =>
      serialized(async () => {
        const meta = await readMeta(ownerId);
        await kv.set(key(ownerId, 'meta'), { ...meta, lastError } satisfies Meta);
      }),

    hasPending: (ownerId) => serialized(async () => (await readOutbox(ownerId)).length),
  };
}
