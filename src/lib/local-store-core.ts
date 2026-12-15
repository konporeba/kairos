// Durable per-owner sync state on the device: the server rows per entity, the outbox of
// changes not yet confirmed by the server, the quarantine of refused changes, and the sync
// status (incl. each entity's fetch cursor). Platform files supply the key-value backend
// (IndexedDB on web, SQLite on native); this core is shared and tested with an in-memory
// backend. Every write goes through one serialized queue so two quick captures can never
// overwrite each other's outbox, and every read-modify-write uses the backend's atomic
// update, so two tabs sharing the storage can't either.
//
// Version 2 (S-02) replaced the S-01 task-only layout. The upgrade runs once per owner, on
// first use, and is crash-safe: the new state is written first (meta, which marks it done,
// last), the old keys are removed only after that, and the outbox and quarantine are merged
// by change id, so nothing queued on either side is lost.
import { marksFromPriority } from '@/lib/priority';
import { emptyRows, ENTITY_NAMES, type EntityRows } from '@/lib/entities';
import type { Change, EntityName, Source } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

export type KeyValue = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  /** Reads and writes one key in a single transaction (atomic across tabs and processes). */
  update(key: string, fn: (old: unknown) => unknown): Promise<void>;
  del(key: string): Promise<void>;
};

/** A change the server rejected for its data; kept (never dropped) until the owner retries or discards it. */
export type QuarantinedChange = { change: Change; error: string; at: string };

/**
 * Per entity: the newest server `updated_at` fetched, when the last full fetch ran, and the
 * columns it fetched (a release that adds columns refetches everything once).
 */
export type FetchState = { cursor: string | null; fullFetchedAt: string | null; columns?: string };

export type StoredState = {
  rows: EntityRows;
  outbox: Change[];
  quarantine: QuarantinedChange[];
  fetch: Record<EntityName, FetchState>;
  lastSyncedAt: string | null;
  lastError: string | null;
};

export type LocalStore = {
  loadState(ownerId: string): Promise<StoredState>;
  /** Replaces one entity's rows; `fetch` (when given) records the fetch that produced them. */
  saveRows<E extends EntityName>(
    ownerId: string,
    entity: E,
    rows: EntityRows[E],
    syncedAt: string,
    fetch?: FetchState,
  ): Promise<void>;
  appendChange(ownerId: string, change: Change): Promise<void>;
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

export const STORE_VERSION = 2;

type Meta = {
  version: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  fetch: Partial<Record<EntityName, FetchState>>;
};

const key = (ownerId: string, name: string) => `kairos.sync.${ownerId}.${name}`;
const rowsKey = (ownerId: string, entity: EntityName) => key(ownerId, `rows.${entity}`);

// --- S-01 layout (version 1), read only to upgrade it ---------------------------------------
const v1Key = (ownerId: string, name: 'snapshot' | 'outbox' | 'quarantine' | 'meta') => `kairos.tasks.${ownerId}.${name}`;
type V1Change = { id: string; task_id: string; edited_at: string; fields: Record<string, unknown> };
type V1Quarantined = { change: V1Change; error: string; at: string };
type V1Meta = { lastSyncedAt: string | null; lastError: string | null };
type V1Task = Omit<Task, 'fieldSource'> & { fieldSource?: Record<string, Source> };

function fromV1Change(c: V1Change): Change {
  return { id: c.id, entity: 'task', row_id: c.task_id, edited_at: c.edited_at, source: 'owner', fields: fromV1Fields(c.fields) };
}

/**
 * An S-01 change may carry `priority` (0..3), which the server no longer accepts: it becomes
 * importance/urgency marks, as the phase 2 migration converted stored tasks. A change that
 * creates the task (it has captured_at) leaves unmarked priorities free for the AI.
 */
function fromV1Fields(fields: Record<string, unknown>): Record<string, unknown> {
  if (!('priority' in fields)) return fields;
  const { priority, ...rest } = fields;
  if ('important' in rest || 'urgent' in rest) return rest;
  return { ...rest, ...marksFromPriority(Number(priority), 'captured_at' in rest) };
}

function fromV1Task(t: V1Task): Task {
  // Everything set before provenance existed was set by the owner (as the server backfills).
  return { ...t, fieldSource: t.fieldSource ?? Object.fromEntries(Object.keys(t.fieldEditedAt ?? {}).map((k) => [k, 'owner'])) };
}

/** Changes from `first`, then those from `second` whose ids are new. */
function unionById<T>(first: T[], second: T[], id: (x: T) => string): T[] {
  const seen = new Set(first.map(id));
  return [...first, ...second.filter((x) => !seen.has(id(x)))];
}

const emptyFetch = (): FetchState => ({ cursor: null, fullFetchedAt: null });

export function createLocalStore(kv: KeyValue): LocalStore {
  let queue: Promise<unknown> = Promise.resolve();
  const upgraded = new Set<string>();

  /** Runs after every earlier write; a failed write rejects its caller but not the queue. */
  function serialized<T>(write: () => Promise<T>): Promise<T> {
    const run = queue.then(write, write);
    queue = run.catch(() => undefined);
    return run;
  }

  const readMeta = async (ownerId: string) => (await kv.get(key(ownerId, 'meta'))) as Meta | undefined;
  const readOutbox = async (ownerId: string) => ((await kv.get(key(ownerId, 'outbox'))) as Change[] | undefined) ?? [];
  const readQuarantine = async (ownerId: string) =>
    ((await kv.get(key(ownerId, 'quarantine'))) as QuarantinedChange[] | undefined) ?? [];
  const updateOutbox = (ownerId: string, fn: (outbox: Change[]) => Change[]) =>
    kv.update(key(ownerId, 'outbox'), (old) => fn((old as Change[] | undefined) ?? []));
  const updateQuarantine = (ownerId: string, fn: (q: QuarantinedChange[]) => QuarantinedChange[]) =>
    kv.update(key(ownerId, 'quarantine'), (old) => fn((old as QuarantinedChange[] | undefined) ?? []));
  const updateMeta = (ownerId: string, fn: (meta: Meta) => Meta) =>
    kv.update(key(ownerId, 'meta'), (old) =>
      fn((old as Meta | undefined) ?? { version: STORE_VERSION, lastSyncedAt: null, lastError: null, fetch: {} }),
    );

  /** Brings this owner's stored state to the current version. Call inside `serialized`. */
  async function ensureUpgraded(ownerId: string): Promise<void> {
    if (upgraded.has(ownerId)) return;
    const meta = await readMeta(ownerId);
    if (!meta || meta.version < STORE_VERSION) {
      const [snapshot, outbox, quarantine, v1Meta] = await Promise.all([
        kv.get(v1Key(ownerId, 'snapshot')) as Promise<V1Task[] | undefined>,
        kv.get(v1Key(ownerId, 'outbox')) as Promise<V1Change[] | undefined>,
        kv.get(v1Key(ownerId, 'quarantine')) as Promise<V1Quarantined[] | undefined>,
        kv.get(v1Key(ownerId, 'meta')) as Promise<V1Meta | undefined>,
      ]);
      // Rows first: a crash before meta is written reruns the upgrade from the old keys.
      await kv.set(rowsKey(ownerId, 'task'), (snapshot ?? []).map(fromV1Task));
      const oldOutbox = (outbox ?? []).map(fromV1Change);
      await updateOutbox(ownerId, (current) => unionById(oldOutbox, current, (c) => c.id));
      const oldQuarantine = (quarantine ?? []).map((q) => ({ ...q, change: fromV1Change(q.change) }));
      await updateQuarantine(ownerId, (current) => unionById(oldQuarantine, current, (q) => q.change.id));
      // No cursors: the first sync after an upgrade is a full fetch.
      await kv.set(key(ownerId, 'meta'), {
        version: STORE_VERSION,
        lastSyncedAt: v1Meta?.lastSyncedAt ?? null,
        lastError: v1Meta?.lastError ?? null,
        fetch: {},
      } satisfies Meta);
    }
    // Only now that the new state is complete: drop the old keys (also after a crash here).
    for (const name of ['snapshot', 'outbox', 'quarantine', 'meta'] as const) {
      if ((await kv.get(v1Key(ownerId, name))) !== undefined) await kv.del(v1Key(ownerId, name));
    }
    upgraded.add(ownerId);
  }

  /** Every operation: wait for earlier writes, make sure the state is current, then run. */
  const op = <T>(ownerId: string, run: () => Promise<T>) =>
    serialized(async () => {
      await ensureUpgraded(ownerId);
      return run();
    });

  return {
    // Reads wait for queued writes so they never see a half-applied state.
    loadState: (ownerId) =>
      op(ownerId, async () => {
        const [stored, outbox, quarantine, meta] = await Promise.all([
          Promise.all(ENTITY_NAMES.map((entity) => kv.get(rowsKey(ownerId, entity)))),
          readOutbox(ownerId),
          readQuarantine(ownerId),
          readMeta(ownerId),
        ]);
        // An entity added by a later release starts empty, with no cursor (a full fetch).
        const rows = emptyRows();
        const fetch = {} as Record<EntityName, FetchState>;
        ENTITY_NAMES.forEach((entity, i) => {
          (rows as Record<EntityName, unknown[]>)[entity] = (stored[i] as unknown[] | undefined) ?? [];
          fetch[entity] = meta?.fetch[entity] ?? emptyFetch();
        });
        return {
          rows,
          outbox,
          quarantine,
          fetch,
          lastSyncedAt: meta?.lastSyncedAt ?? null,
          lastError: meta?.lastError ?? null,
        };
      }),

    saveRows: (ownerId, entity, rows, syncedAt, fetch) =>
      op(ownerId, async () => {
        await kv.set(rowsKey(ownerId, entity), rows);
        await updateMeta(ownerId, (meta) => ({
          ...meta,
          lastSyncedAt: syncedAt,
          lastError: null,
          fetch: fetch ? { ...meta.fetch, [entity]: fetch } : meta.fetch,
        }));
      }),

    appendChange: (ownerId, change) => op(ownerId, () => updateOutbox(ownerId, (outbox) => [...outbox, change])),

    removeChanges: (ownerId, ids) =>
      op(ownerId, () => {
        const drop = new Set(ids);
        return updateOutbox(ownerId, (outbox) => outbox.filter((c) => !drop.has(c.id)));
      }),

    setSyncStatus: (ownerId, { lastError }) => op(ownerId, () => updateMeta(ownerId, (meta) => ({ ...meta, lastError }))),

    // Quarantine first, then drop from the outbox: an interruption between the two leaves
    // the change in both places (harmless; replays are idempotent), never in neither.
    quarantineChange: (ownerId, changeId, error, at) =>
      op(ownerId, async () => {
        const change = (await readOutbox(ownerId)).find((c) => c.id === changeId);
        if (!change) return;
        await updateQuarantine(ownerId, (q) => [...q.filter((x) => x.change.id !== changeId), { change, error, at }]);
        await updateOutbox(ownerId, (outbox) => outbox.filter((c) => c.id !== changeId));
      }),

    // Outbox first, then clear the quarantine, for the same reason.
    releaseQuarantine: (ownerId) =>
      op(ownerId, async () => {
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
      op(ownerId, () => updateQuarantine(ownerId, (q) => q.filter((x) => x.change.id !== changeId))),

    hasPending: (ownerId) =>
      op(ownerId, async () => (await readOutbox(ownerId)).length + (await readQuarantine(ownerId)).length),
  };
}
