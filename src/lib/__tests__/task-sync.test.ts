import { createTaskStore, type KeyValue } from '@/lib/task-store-core';
import { type ApiResult, createTaskSync, RETRY_DELAYS_MS, type SyncApi } from '@/lib/task-sync';
import type { Task, TaskChange } from '@/lib/tasks';

const OWNER = '11111111-1111-4111-8111-111111111111';

function memoryKeyValue(): KeyValue {
  const data = new Map<string, unknown>();
  return {
    get: async (k) => structuredClone(data.get(k)),
    set: async (k, v) => {
      data.set(k, structuredClone(v));
    },
  };
}

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** A fake server: applies changes into `rows`, unless a scripted result is queued. */
function fakeApi() {
  const rows = new Map<string, Task>();
  const sent: string[][] = [];
  const scripted: (ApiResult<unknown> | Deferred<ApiResult<unknown>>)[] = [];
  let session = true;
  const api: SyncApi = {
    hasSession: async () => session,
    async applyChanges(changes: TaskChange[]) {
      sent.push(changes.map((c) => c.id));
      const next = scripted.shift();
      const result = next && 'promise' in next ? await next.promise : next;
      if (result && !result.ok) return result;
      for (const c of changes) {
        const existing = rows.get(c.task_id);
        rows.set(c.task_id, {
          id: c.task_id,
          title: c.fields.title ?? existing?.title ?? '',
          rawInput: c.fields.raw_input ?? existing?.rawInput ?? '',
          dueDate: c.fields.due_date !== undefined ? c.fields.due_date : (existing?.dueDate ?? null),
          dueTime: c.fields.due_time !== undefined ? c.fields.due_time : (existing?.dueTime ?? null),
          priority: c.fields.priority ?? existing?.priority ?? 0,
          completedAt: c.fields.completed_at !== undefined ? c.fields.completed_at : (existing?.completedAt ?? null),
          deletedAt: c.fields.deleted_at !== undefined ? c.fields.deleted_at : (existing?.deletedAt ?? null),
          capturedAt: c.fields.captured_at ?? existing?.capturedAt ?? '',
          fieldEditedAt: {},
        });
      }
      return { ok: true, data: null };
    },
    fetchTasks: async () => ({ ok: true, data: [...rows.values()].filter((t) => !t.deletedAt) }),
  };
  return {
    api,
    rows,
    sent,
    scripted,
    setSession: (v: boolean) => {
      session = v;
    },
  };
}

function setup() {
  const kv = memoryKeyValue();
  const store = createTaskStore(kv);
  const server = fakeApi();
  let n = 0;
  const sync = createTaskSync({
    ownerId: OWNER,
    store,
    api: server.api,
    now: () => new Date(2026, 11, 14, 10, 0),
    newId: () => `id-${++n}`,
  });
  return { store, server, sync };
}

const NETWORK_DOWN: ApiResult<unknown> = { ok: false, network: true, message: 'TypeError: Failed to fetch' };
const SERVER_ERROR: ApiResult<unknown> = { ok: false, network: false, message: 'permission denied' };

afterEach(() => {
  jest.useRealTimers();
});

describe('task sync', () => {
  it('stores a capture on the device before syncing, then syncs and clears it', async () => {
    const { store, server, sync } = setup();
    const send = deferred<ApiResult<unknown>>();
    server.scripted.push(send);

    const taskId = await sync.capture('dentist tomorrow 3pm !!!');
    // Stored and visible while the send is still in flight.
    expect((await store.loadState(OWNER)).outbox).toHaveLength(1);
    expect(sync.getState().tasks).toEqual([
      expect.objectContaining({ id: taskId, title: 'dentist', dueDate: '2026-12-15', dueTime: '15:00', priority: 3, pending: true }),
    ]);
    expect(sync.getState().pendingCount).toBe(1);

    send.resolve({ ok: true, data: null });
    await sync.sync();
    expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'idle', lastError: null });
    expect(sync.getState().tasks).toEqual([expect.objectContaining({ id: taskId, title: 'dentist', pending: false })]);
    expect((await store.loadState(OWNER)).outbox).toEqual([]);
    expect((await store.loadState(OWNER)).snapshot).toHaveLength(1);
  });

  it('ignores blank captures', async () => {
    const { sync, store } = setup();
    expect(await sync.capture('   ')).toBeNull();
    expect((await store.loadState(OWNER)).outbox).toEqual([]);
  });

  it('keeps the outbox intact when the server rejects the batch, and reports the error', async () => {
    const { store, server, sync } = setup();
    server.scripted.push(SERVER_ERROR);
    await sync.capture('buy milk');
    await sync.sync();

    expect(sync.getState()).toMatchObject({ pendingCount: 1, syncState: 'failing', lastError: 'permission denied' });
    expect((await store.loadState(OWNER)).outbox).toHaveLength(1);
    expect((await store.loadState(OWNER)).lastError).toBe('permission denied');
    expect(sync.getState().tasks[0]).toMatchObject({ title: 'buy milk', pending: true });
    sync.stop();
  });

  it('retries after a timeout with the same change ids', async () => {
    const { server, sync } = setup();
    server.scripted.push(NETWORK_DOWN);
    await sync.capture('buy milk');
    await sync.sync();
    expect(sync.getState()).toMatchObject({ syncState: 'offline', lastError: null, pendingCount: 1 });

    await sync.retry();
    expect(server.sent).toEqual([['id-2'], ['id-2']]);
    expect(server.rows.size).toBe(1);
    expect(sync.getState()).toMatchObject({ syncState: 'idle', pendingCount: 0 });
  });

  it('keeps changes appended during an in-flight sync and removes only the sent ids', async () => {
    const { store, server, sync } = setup();
    const send = deferred<ApiResult<unknown>>();
    server.scripted.push(send);

    await sync.capture('first');
    const running = sync.sync();
    await sync.capture('second'); // appended while the first batch is being sent

    send.resolve({ ok: true, data: null });
    await running;

    expect(server.sent[0]).toEqual(['id-2']);
    expect(server.sent[1]).toEqual(['id-4']);
    expect((await store.loadState(OWNER)).outbox).toEqual([]);
    expect(sync.getState().tasks.map((t) => t.title).sort()).toEqual(['first', 'second']);
  });

  it('sends nothing without a usable session and keeps the change queued', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    await sync.capture('buy milk');
    await sync.sync();
    expect(server.sent).toEqual([]);
    expect(sync.getState()).toMatchObject({ syncState: 'offline', pendingCount: 1 });
    sync.stop();
  });

  it('restores the outbox from the device store on the next launch', async () => {
    const kv = memoryKeyValue();
    const server = fakeApi();
    server.setSession(false);
    const first = createTaskSync({ ownerId: OWNER, store: createTaskStore(kv), api: server.api });
    await first.capture('offline capture');
    first.stop();

    const second = createTaskSync({ ownerId: OWNER, store: createTaskStore(kv), api: server.api });
    await second.ready;
    expect(second.getState().tasks).toEqual([expect.objectContaining({ title: 'offline capture', pending: true })]);

    server.setSession(true);
    await second.sync();
    expect(second.getState().pendingCount).toBe(0);
  });

  it('backs off 5 s, 30 s, 2 min, then every 2 min while changes are pending', async () => {
    jest.useFakeTimers();
    const { server, sync } = setup();
    server.scripted.push(NETWORK_DOWN, NETWORK_DOWN, NETWORK_DOWN, NETWORK_DOWN);
    await sync.capture('buy milk');
    await sync.sync();
    expect(server.sent).toHaveLength(1);

    for (const [i, delay] of [...RETRY_DELAYS_MS, 120_000].entries()) {
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(server.sent).toHaveLength(i + 1);
      await jest.advanceTimersByTimeAsync(1);
      expect(server.sent).toHaveLength(i + 2);
    }
    expect(sync.getState().pendingCount).toBe(0);
    sync.stop();
  });

  it('gives two quick edits distinct, increasing edit times', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    const id = (await sync.capture('x')) as string;
    await sync.complete(id, true);
    await sync.complete(id, false);
    const times = (await store.loadState(OWNER)).outbox.map((c) => Date.parse(c.edited_at));
    expect(times[1]).toBeGreaterThan(times[0]);
    expect(times[2]).toBeGreaterThan(times[1]);
    expect(sync.getState().tasks[0].completedAt).toBeNull();
    sync.stop();
  });
});
