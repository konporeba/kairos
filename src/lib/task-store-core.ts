// Durable per-owner task state on the device: the last server snapshot, the outbox of
// changes not yet confirmed by the server, and the sync status. Platform files supply the
// key-value backend (IndexedDB on web, SQLite on native); this core is shared and tested
// with an in-memory backend. Every write goes through one serialized queue so two quick
// captures can never overwrite each other's outbox, and every read-modify-write uses the
// backend's atomic update, so two tabs sharing the storage can't either.
import type { Task, TaskChange } from '@/lib/tasks';

export type KeyValue = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  /** Reads and writes one key in a single transaction (atomic across tabs and processes). */
  update(key: string, fn: (old: unknown) => unknown): Promise<void>;
};

/** A change the server rejected for its data; kept (never dropped) until the owner retries or discards it. */
export type QuarantinedChange = { change: TaskChange; error: string; at: string };

export type StoredState = {
  snapshot: Task[];
  outbox: TaskChange[];
  quarantine: QuarantinedChange[];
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
  /** Moves one change from the outbox to the quarantine, in one write step. */
  quarantineChange(ownerId: string, changeId: string, error: string, at: string): Promise<void>;
  /** Moves every quarantined change back to the front of the outbox (for Retry). */
  releaseQuarantine(ownerId: string): Promise<void>;
  /** Deletes a quarantined change for good (the owner chose Discard). */
  discardQuarantined(ownerId: string, changeId: string): Promise<void>;
  /** Number of changes not on the server yet for this owner (queued or quarantined). */
  hasPending(ownerId: string): Promise<number>;
};

type Meta = { lastSyncedAt: string | null; lastError: string | null };

const key = (ownerId: string, name: 'snapshot' | 'outbox' | 'quarantine' | 'meta') => `kairos.tasks.${ownerId}.${name}`;

export function createTaskStore(kv: KeyValue): TaskStore {
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs after every earlier write; a failed write rejects its caller but not the queue. */
  function serialized<T>(write: () => Promise<T>): Promise<T> {
    const run = queue.then(write, write);
    queue = run.catch(() => undefined);
    return run;
  }

  const updateOutbox = (ownerId: string, fn: (outbox: TaskChange[]) => TaskChange[]) =>
    kv.update(key(ownerId, 'outbox'), (old) => fn((old as TaskChange[] | undefined) ?? []));
  const updateQuarantine = (ownerId: string, fn: (q: QuarantinedChange[]) => QuarantinedChange[]) =>
    kv.update(key(ownerId, 'quarantine'), (old) => fn((old as QuarantinedChange[] | undefined) ?? []));

  const readOutbox = async (ownerId: string) => ((await kv.get(key(ownerId, 'outbox'))) as TaskChange[] | undefined) ?? [];
  const readQuarantine = async (ownerId: string) =>
    ((await kv.get(key(ownerId, 'quarantine'))) as QuarantinedChange[] | undefined) ?? [];
  const readMeta = async (ownerId: string): Promise<Meta> =>
    ((await kv.get(key(ownerId, 'meta'))) as Meta | undefined) ?? { lastSyncedAt: null, lastError: null };

  return {
    // Reads wait for queued writes so they never see a half-applied state.
    loadState: (ownerId) =>
      serialized(async () => {
        const [snapshot, outbox, quarantine, meta] = await Promise.all([
          kv.get(key(ownerId, 'snapshot')) as Promise<Task[] | undefined>,
          readOutbox(ownerId),
          readQuarantine(ownerId),
          readMeta(ownerId),
        ]);
        return { snapshot: snapshot ?? [], outbox, quarantine, ...meta };
      }),

    saveSnapshot: (ownerId, snapshot, syncedAt) =>
      serialized(async () => {
        await kv.set(key(ownerId, 'snapshot'), snapshot);
        await kv.set(key(ownerId, 'meta'), { lastSyncedAt: syncedAt, lastError: null } satisfies Meta);
      }),

    appendChange: (ownerId, change) =>
      serialized(() => updateOutbox(ownerId, (outbox) => [...outbox, change])),

    removeChanges: (ownerId, ids) =>
      serialized(() => {
        const drop = new Set(ids);
        return updateOutbox(ownerId, (outbox) => outbox.filter((c) => !drop.has(c.id)));
      }),

    setSyncStatus: (ownerId, { lastError }) =>
      serialized(() =>
        kv.update(key(ownerId, 'meta'), (old) => ({
          lastSyncedAt: (old as Meta | undefined)?.lastSyncedAt ?? null,
          lastError,
        }) satisfies Meta),
      ),

    // Quarantine first, then drop from the outbox: an interruption between the two leaves
    // the change in both places (harmless; replays are idempotent), never in neither.
    quarantineChange: (ownerId, changeId, error, at) =>
      serialized(async () => {
        const change = (await readOutbox(ownerId)).find((c) => c.id === changeId);
        if (!change) return;
        await updateQuarantine(ownerId, (q) => [...q.filter((x) => x.change.id !== changeId), { change, error, at }]);
        await updateOutbox(ownerId, (outbox) => outbox.filter((c) => c.id !== changeId));
      }),

    // Outbox first, then clear the quarantine, for the same reason.
    releaseQuarantine: (ownerId) =>
      serialized(async () => {
        const quarantine = await readQuarantine(ownerId);
        if (quarantine.length === 0) return;
        const released = new Set(quarantine.map((q) => q.change.id));
        await updateOutbox(ownerId, (outbox) => {
          const queued = new Set(outbox.map((c) => c.id));
          return [...quarantine.map((q) => q.change).filter((c) => !queued.has(c.id)), ...outbox];
        });
        // Only the released ones: another tab may have quarantined more meanwhile.
        await updateQuarantine(ownerId, (q) => q.filter((x) => !released.has(x.change.id)));
      }),

    discardQuarantined: (ownerId, changeId) =>
      serialized(() => updateQuarantine(ownerId, (q) => q.filter((x) => x.change.id !== changeId))),

    hasPending: (ownerId) =>
      serialized(async () => (await readOutbox(ownerId)).length + (await readQuarantine(ownerId)).length),
  };
}
