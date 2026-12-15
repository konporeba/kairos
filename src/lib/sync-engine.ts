// Sync engine: every edit is written to the device store first, then sent to the server's
// apply_changes; a change leaves the outbox only after the server confirmed it. After a
// successful send each entity is fetched: only rows changed since the last fetch, plus a full
// fetch when there is no cursor yet or the last one is a day old. One sync runs at a time;
// failures keep everything queued and retry with back-off. A change the server rejects for
// its data is moved to a quarantine the owner sees (never dropped), so it cannot block the
// rest of the queue. No network or storage code here: both are injected, so the guarantees
// are unit-tested.
import { parseCapture, type TokenKind } from '@/lib/capture-parser';
import { emptyRows, ENTITIES, ENTITY_NAMES, type EntityRows } from '@/lib/entities';
import type { FetchState, LocalStore, QuarantinedChange } from '@/lib/local-store-core';
import { type Change, type EntityName, mergeRows, overlay, type Source, type SyncRow } from '@/lib/sync-model';
import type { PendingTask, TaskFields } from '@/lib/tasks';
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

/** A full fetch at least this often keeps the device copy honest (e.g. rows that left the window). */
export const FULL_FETCH_EVERY_MS = 24 * 60 * 60 * 1000;

export type QuarantinedSummary = { changeId: string; taskId: string; title: string; isCapture: boolean; error: string };

/** Rows from a fetch, and the newest server `updated_at` among them (null when none). */
export type Fetched<T> = { rows: T[]; newest: string | null };

export type SyncApi = {
  /** True when a usable (unexpired) session for this owner exists; false waits like offline. */
  hasSession(ownerId: string): Promise<boolean>;
  /** Applies the changes; resolves with the affected rows per entity as the server now has them. */
  applyChanges(changes: Change[]): Promise<ApiResult<Partial<EntityRows>>>;
  /**
   * With `since` null: the entity's full window (see EntityDef.fullFetchFilters). Otherwise
   * every row changed since then (the API re-reads a few minutes before it, for rows that
   * committed late).
   */
  fetchRows<E extends EntityName>(entity: E, since: string | null, now: Date): Promise<ApiResult<Fetched<EntityRows[E][number]>>>;
};

export type SyncState = 'idle' | 'syncing' | 'offline' | 'failing';

export type SyncEngineState = {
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

export type SyncEngineDeps = {
  ownerId: string;
  store: LocalStore;
  api: SyncApi;
  now?: () => Date;
  newId?: () => string;
};

export type SyncEngine = ReturnType<typeof createSyncEngine>;

const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : Date.parse(b) > Date.parse(a) ? b : a);

export function createSyncEngine({ ownerId, store, api, now = () => new Date(), newId = () => randomUuid() }: SyncEngineDeps) {
  let rows: EntityRows = emptyRows();
  let fetchState: Record<EntityName, FetchState> = { task: { cursor: null, fullFetchedAt: null } };
  let outbox: Change[] = [];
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
  /** A fetch failed: retry it even when nothing is queued. */
  let needsRefetch = false;

  const listeners = new Set<() => void>();
  let visible: { task: PendingTask[] } = { task: [] };
  let state: SyncEngineState = compute();

  function compute(): SyncEngineState {
    visible = { task: overlay(ENTITIES.task, rows.task, outbox) };
    return {
      loaded,
      tasks: visible.task,
      pendingCount: outbox.length,
      oldestPendingAt: outbox[0]?.edited_at ?? null,
      syncState,
      lastError,
      lastSyncedAt,
      quarantined: quarantine.map(({ change, error }) => {
        const title = typeof change.fields.title === 'string' ? change.fields.title : undefined;
        const isCapture = change.entity === 'task' && title !== undefined && change.fields.captured_at !== undefined;
        const known = change.entity === 'task' ? rows.task.find((t) => t.id === change.row_id) : undefined;
        return { changeId: change.id, taskId: change.row_id, title: title ?? known?.title ?? 'A task', isCapture, error };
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
      rows = stored.rows;
      fetchState = stored.fetch;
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
  function editTime(entity: EntityName, rowId: string, fieldNames: string[]): string {
    let floor = lastEditMs;
    const row: SyncRow | undefined = visible[entity].find((r) => r.id === rowId);
    for (const name of fieldNames) {
      const stamp = row?.fieldEditedAt[name];
      if (stamp) floor = Math.max(floor, Date.parse(stamp) || 0);
    }
    const ms = Math.max(now().getTime(), floor + 1);
    lastEditMs = ms;
    return new Date(ms).toISOString();
  }

  /** Stamps and stores one edit. `fields` may depend on the edit time (e.g. completed_at). */
  async function enqueue(
    entity: EntityName,
    rowId: string,
    fields: Record<string, unknown> | ((editedAt: string) => Record<string, unknown>),
    names: string[] = typeof fields === 'function' ? [] : Object.keys(fields),
    source: Source = 'owner',
  ): Promise<void> {
    await ready;
    const editedAt = editTime(entity, rowId, names);
    const change: Change = {
      id: newId(),
      entity,
      row_id: rowId,
      edited_at: editedAt,
      source,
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
   * The server confirmed these changes. Its copy of the affected rows goes into the device
   * copy (stored first), and only then do the changes leave the outbox, so a row is never in
   * neither place, even if the fetch that follows fails.
   */
  async function confirmSent(changes: Change[], returned: Partial<EntityRows>) {
    const at = now().toISOString();
    for (const entity of ENTITY_NAMES) {
      const incoming = returned[entity] ?? [];
      if (incoming.length === 0) continue;
      const merged = mergeRows(rows[entity], incoming);
      await store.saveRows(ownerId, entity, merged, at);
      rows = { ...rows, [entity]: merged };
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
  async function sendOneByOne(batch: Change[]): Promise<{ network: boolean; message: string } | null> {
    for (const change of batch) {
      if (stopped) return null;
      const result = await api.applyChanges([change]);
      if (result.ok) {
        await confirmSent([change], result.data ?? {});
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

  /** Fetches one entity (full or changed rows) and stores it. False when the run must stop. */
  async function fetchEntity(entity: EntityName): Promise<boolean> {
    const at = now();
    const def = ENTITIES[entity];
    const { cursor, fullFetchedAt, columns } = fetchState[entity];
    const full =
      cursor === null ||
      fullFetchedAt === null ||
      columns !== def.columns || // rows stored by an older release lack the new fields
      at.getTime() - Date.parse(fullFetchedAt) >= FULL_FETCH_EVERY_MS;
    const fetched = await api.fetchRows(entity, full ? null : cursor, at);
    if (stopped) return false;
    if (!fetched.ok) {
      needsRefetch = true;
      await fail(fetched);
      return false;
    }
    // Signed out (or the session ended) while fetching: the reply came as anon, so it is
    // empty by RLS and must never replace the owner's stored rows.
    if (!(await api.hasSession(ownerId)) || stopped) {
      if (!stopped) await fail({ network: true, message: 'Waiting for sign-in to refresh' });
      return false;
    }
    const next = (full ? fetched.data.rows : mergeRows(rows[entity], fetched.data.rows)).filter((r) => def.keep(r, at));
    const nextFetch: FetchState = {
      cursor: full ? fetched.data.newest : later(cursor, fetched.data.newest),
      fullFetchedAt: full ? at.toISOString() : fullFetchedAt,
      columns: full ? def.columns : columns,
    };
    const syncedAt = at.toISOString();
    await store.saveRows(ownerId, entity, next, syncedAt, nextFetch);
    rows = { ...rows, [entity]: next };
    fetchState = { ...fetchState, [entity]: nextFetch };
    lastSyncedAt = syncedAt;
    return true;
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
          await confirmSent(batch, sent.data ?? {});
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

      for (const entity of ENTITY_NAMES) {
        if (stopped || !(await fetchEntity(entity))) return;
      }
      needsRefetch = false;
      lastError = null;
      syncState = 'idle';
      attempt = 0;
      emit();
      if (outbox.length > 0) rerun = true;
    } catch (error) {
      await fail({ network: false, message: messageOf(error) });
    }
  }

  /** Sends pending changes and fetches. Concurrent calls share the run; one more follows if asked. */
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

  const task = (id: string, fields: TaskFields | ((editedAt: string) => TaskFields), names?: string[]) =>
    enqueue('task', id, fields, names);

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
      await task(taskId, (editedAt) => {
        const parsed = parseCapture(text, new Date(editedAt), ignored);
        // Only what the owner wrote is sent: a field left empty gets no "set by the owner" stamp,
        // so the AI (S-04) may still fill it.
        const fields: TaskFields = { title: parsed.title, raw_input: parsed.rawInput, captured_at: editedAt };
        if (parsed.dueDate !== null) fields.due_date = parsed.dueDate;
        if (parsed.dueTime !== null) fields.due_time = parsed.dueTime;
        if (parsed.important !== null) fields.important = parsed.important;
        if (parsed.urgent !== null) fields.urgent = parsed.urgent;
        return fields;
      });
      return taskId;
    },
    update: (id: string, fields: TaskFields) => task(id, fields),
    complete: (id: string, done: boolean) => task(id, (editedAt) => ({ completed_at: done ? editedAt : null }), ['completed_at']),
    remove: (id: string) => task(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']),
    restore: (id: string) => task(id, { deleted_at: null }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
