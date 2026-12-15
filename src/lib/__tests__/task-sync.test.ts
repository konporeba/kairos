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
    update: async (k, fn) => {
      data.set(k, structuredClone(fn(structuredClone(data.get(k)))));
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
  const scripted: (ApiResult<Task[]> | Deferred<ApiResult<Task[]>>)[] = [];
  /** Change ids the server refuses (like a constraint error): the whole batch rolls back. */
  const rejected = new Map<string, string>();
  const fetchScript: ApiResult<Task[]>[] = [];
  let session = true;
  const api: SyncApi = {
    hasSession: async () => session,
    async applyChanges(changes: TaskChange[]) {
      sent.push(changes.map((c) => c.id));
      const next = scripted.shift();
      const result = next && 'promise' in next ? await next.promise : next;
      if (result && !result.ok) return result;
      const refused = changes.find((c) => rejected.has(c.id));
      if (refused) return { ok: false, network: false, status: 400, message: rejected.get(refused.id) as string };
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
          fieldEditedAt: {
            ...existing?.fieldEditedAt,
            ...Object.fromEntries(Object.keys(c.fields).map((f) => [f, c.edited_at])),
          },
        });
      }
      const ids = new Set(changes.map((c) => c.task_id));
      return { ok: true, data: [...rows.values()].filter((t) => ids.has(t.id)) };
    },
    async fetchTasks() {
      const next = fetchScript.shift();
      if (next) return next;
      return { ok: true, data: [...rows.values()].filter((t) => !t.deletedAt) };
    },
  };
  return {
    api,
    rows,
    sent,
    scripted,
    rejected,
    fetchScript,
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

const NETWORK_DOWN: ApiResult<Task[]> = { ok: false, network: true, message: 'TypeError: Failed to fetch' };
const SERVER_ERROR: ApiResult<Task[]> = { ok: false, network: false, message: 'permission denied' };

afterEach(() => {
  jest.useRealTimers();
});

describe('task sync', () => {
  it('stores a capture on the device before syncing, then syncs and clears it', async () => {
    const { store, server, sync } = setup();
    const send = deferred<ApiResult<Task[]>>();
    server.scripted.push(send);

    const taskId = await sync.capture('dentist tomorrow 3pm !!!');
    // Stored and visible while the send is still in flight.
    expect((await store.loadState(OWNER)).outbox).toHaveLength(1);
    expect(sync.getState().tasks).toEqual([
      expect.objectContaining({ id: taskId, title: 'dentist', dueDate: '2026-12-15', dueTime: '15:00', priority: 3, pending: true }),
    ]);
    expect(sync.getState().pendingCount).toBe(1);

    send.resolve({ ok: true, data: [] });
    await sync.sync();
    expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'idle', lastError: null });
    expect(sync.getState().tasks).toEqual([expect.objectContaining({ id: taskId, title: 'dentist', pending: false })]);
    expect((await store.loadState(OWNER)).outbox).toEqual([]);
    expect((await store.loadState(OWNER)).snapshot).toHaveLength(1);
  });

  it('keeps a synced capture visible when the refetch fails, and retries the refetch', async () => {
    jest.useFakeTimers();
    const { store, server, sync } = setup();
    server.fetchScript.push(NETWORK_DOWN as ApiResult<Task[]>);
    await sync.ready;
    const states: number[] = [];
    sync.subscribe(() => states.push(sync.getState().tasks.length));

    await sync.capture('buy milk');
    await sync.sync();

    // Never a moment with the task missing from the screen.
    expect(states.every((n) => n === 1)).toBe(true);
    expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'offline' });
    expect(sync.getState().tasks).toEqual([expect.objectContaining({ title: 'buy milk', pending: false })]);
    expect((await store.loadState(OWNER)).snapshot).toEqual([expect.objectContaining({ title: 'buy milk' })]);

    // The failed refetch is retried even though nothing is queued.
    const fetch = jest.spyOn(server.api, 'fetchTasks');
    await jest.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sync.getState().syncState).toBe('idle');
    sync.stop();
  });

  it('never replaces the stored snapshot with a reply that arrives after sign-out', async () => {
    const { store, server, sync } = setup();
    await sync.capture('keep me');
    await sync.sync();
    expect((await store.loadState(OWNER)).snapshot).toHaveLength(1);

    const reply = deferred<ApiResult<Task[]>>();
    const fetchSpy = jest.spyOn(server.api, 'fetchTasks').mockReturnValueOnce(reply.promise);
    const running = sync.sync();
    while (fetchSpy.mock.calls.length === 0) await Promise.resolve(); // the fetch is now in flight
    sync.stop(); // signed out while the fetch is in flight
    server.setSession(false);
    reply.resolve({ ok: true, data: [] }); // anon sees nothing under RLS
    await running;

    expect((await store.loadState(OWNER)).snapshot).toEqual([expect.objectContaining({ title: 'keep me' })]);
  });

  it('does not save an empty snapshot when the session ends during the fetch', async () => {
    const { store, server, sync } = setup();
    await sync.capture('keep me');
    await sync.sync();

    jest.spyOn(server.api, 'fetchTasks').mockImplementationOnce(async () => {
      server.setSession(false); // e.g. "Sign out everywhere" from another device
      return { ok: true, data: [] };
    });
    await sync.sync();

    expect((await store.loadState(OWNER)).snapshot).toHaveLength(1);
    expect(sync.getState().tasks).toHaveLength(1);
    expect(sync.getState().syncState).toBe('offline');
    sync.stop();
  });

  it('two stores sharing the device storage (two tabs) never drop each other\'s changes', async () => {
    const kv = memoryKeyValue();
    const tabA = createTaskStore(kv);
    const tabB = createTaskStore(kv);
    const change = (id: string): TaskChange => ({ id, task_id: id, edited_at: '2026-12-14T09:00:00.000Z', fields: { title: id } });
    await Promise.all([
      tabA.appendChange(OWNER, change('a1')),
      tabB.appendChange(OWNER, change('b1')),
      tabA.appendChange(OWNER, change('a2')),
      tabB.appendChange(OWNER, change('b2')),
    ]);
    expect((await tabA.loadState(OWNER)).outbox.map((c) => c.id).sort()).toEqual(['a1', 'a2', 'b1', 'b2']);
  });

  describe('edit times when the clock moves back', () => {
    it('a new edit stays later than the queued ones after a restart', async () => {
      const kv = memoryKeyValue();
      const server = fakeApi();
      server.setSession(false);
      let n = 0;
      const newId = () => `id-${++n}`;
      const first = createTaskSync({
        ownerId: OWNER, store: createTaskStore(kv), api: server.api, newId,
        now: () => new Date('2026-12-14T10:00:00.000Z'),
      });
      const taskId = (await first.capture('buy milk')) as string;
      await first.update(taskId, { title: 'buy oat milk' });
      first.stop();

      const second = createTaskSync({
        ownerId: OWNER, store: createTaskStore(kv), api: server.api, newId,
        now: () => new Date('2026-12-14T09:00:00.000Z'), // clock set back an hour
      });
      await second.update(taskId, { title: 'buy soy milk' });
      expect(second.getState().tasks[0].title).toBe('buy soy milk');
      const outbox = (await createTaskStore(kv).loadState(OWNER)).outbox;
      expect(Date.parse(outbox[2].edited_at)).toBeGreaterThan(Date.parse(outbox[1].edited_at));
      second.stop();
    });

    it('a new edit stays later than the synced stamp on that field', async () => {
      const kv = memoryKeyValue();
      const server = fakeApi();
      let clock = new Date('2026-12-14T10:00:00.000Z');
      let n = 0;
      const sync = createTaskSync({
        ownerId: OWNER, store: createTaskStore(kv), api: server.api,
        now: () => clock, newId: () => `id-${++n}`,
      });
      const taskId = (await sync.capture('buy milk')) as string;
      await sync.complete(taskId, true);
      await sync.sync();
      sync.stop();

      // Relaunch with the clock behind the server's stamp: only the snapshot knows the stamp.
      clock = new Date('2026-12-14T08:00:00.000Z');
      const relaunched = createTaskSync({
        ownerId: OWNER, store: createTaskStore(kv), api: server.api,
        now: () => clock, newId: () => `id-${++n}`,
      });
      await relaunched.complete(taskId, false); // un-complete, with the clock behind the stamp
      expect(relaunched.getState().tasks[0].completedAt).toBeNull();
      relaunched.stop();
    });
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
    const send = deferred<ApiResult<Task[]>>();
    server.scripted.push(send);

    await sync.capture('first');
    const running = sync.sync();
    await sync.capture('second'); // appended while the first batch is being sent

    send.resolve({ ok: true, data: [] });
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

  describe('changes the server refuses', () => {
    it('quarantines only the refused change and syncs the rest of the batch', async () => {
      const { store, server, sync } = setup();
      server.setSession(false);
      await sync.capture('first'); // change id-2
      await sync.capture('bad'); // change id-4
      await sync.capture('third'); // change id-6
      await sync.sync(); // let the offline attempts finish
      server.rejected.set('id-4', 'new row violates check constraint');
      server.setSession(true);
      await sync.sync();

      expect(server.sent).toEqual([['id-2', 'id-4', 'id-6'], ['id-2'], ['id-4'], ['id-6']]);
      expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'idle' });
      expect(sync.getState().quarantined).toEqual([
        expect.objectContaining({ changeId: 'id-4', title: 'bad', isCapture: true, error: 'new row violates check constraint' }),
      ]);
      expect(sync.getState().tasks.map((t) => t.title).sort()).toEqual(['first', 'third']);
      const stored = await store.loadState(OWNER);
      expect(stored.outbox).toEqual([]);
      expect(stored.quarantine.map((q) => q.change.id)).toEqual(['id-4']);
      expect(await store.hasPending(OWNER)).toBe(1);
    });

    it('keeps later captures syncing while a refused change waits', async () => {
      const { server, sync } = setup();
      server.rejected.set('id-2', 'refused');
      await sync.capture('bad');
      await sync.sync();
      await sync.capture('next');
      await sync.sync();
      expect(server.rows.has('id-3')).toBe(true);
      expect(sync.getState().quarantined).toHaveLength(1);
    });

    it('does not quarantine on server errors that are not about the data', async () => {
      const { server, sync } = setup();
      server.scripted.push({ ok: false, network: false, status: 500, message: 'internal error' });
      await sync.capture('buy milk');
      await sync.sync();
      expect(sync.getState()).toMatchObject({ pendingCount: 1, syncState: 'failing', quarantined: [] });
      sync.stop();
    });

    it('keeps changes queued (not quarantined) while the project is over its Free quota (402)', async () => {
      const { server, sync } = setup();
      server.scripted.push({ ok: false, network: false, status: 402, message: 'Payment Required' });
      await sync.capture('buy milk');
      await sync.sync();
      expect(sync.getState()).toMatchObject({ pendingCount: 1, syncState: 'failing', quarantined: [] });
      expect(server.sent).toEqual([['id-2']]); // no one-by-one resend
      sync.stop();
    });

    it('stops at a network failure while sending one by one and keeps the rest queued', async () => {
      const { server, sync } = setup();
      server.setSession(false);
      await sync.capture('bad'); // id-2
      await sync.capture('second'); // id-4
      await sync.sync(); // let the offline attempts finish
      server.setSession(true);
      server.scripted.push(
        { ok: false, network: false, status: 400, message: 'refused' }, // the batch
        { ok: false, network: false, status: 400, message: 'refused' }, // id-2 alone
        NETWORK_DOWN, // id-4 alone
      );
      await sync.sync();
      expect(server.sent).toEqual([['id-2', 'id-4'], ['id-2'], ['id-4']]);
      expect(sync.getState().quarantined.map((q) => q.changeId)).toEqual(['id-2']);
      expect(sync.getState()).toMatchObject({ pendingCount: 1, syncState: 'offline' });
      sync.stop();
    });

    it('Retry puts refused changes back first; Discard deletes them for good', async () => {
      const { store, server, sync } = setup();
      server.rejected.set('id-2', 'refused');
      await sync.capture('bad');
      await sync.sync();
      expect(sync.getState().quarantined).toHaveLength(1);

      server.rejected.clear(); // e.g. the server was fixed
      await sync.retry();
      expect(sync.getState()).toMatchObject({ pendingCount: 0, quarantined: [] });
      expect(server.rows.has('id-1')).toBe(true);

      server.rejected.set('id-4', 'refused');
      await sync.capture('worse');
      await sync.sync();
      await sync.discard('id-4');
      expect(sync.getState().quarantined).toEqual([]);
      expect((await store.loadState(OWNER)).quarantine).toEqual([]);
    });

    it('restores the quarantine from the device store on the next launch', async () => {
      const kv = memoryKeyValue();
      const server = fakeApi();
      server.rejected.set('id-2', 'refused');
      let n = 0;
      const first = createTaskSync({ ownerId: OWNER, store: createTaskStore(kv), api: server.api, newId: () => `id-${++n}` });
      await first.capture('bad');
      await first.sync();
      first.stop();
      const second = createTaskSync({ ownerId: OWNER, store: createTaskStore(kv), api: server.api });
      await second.ready;
      expect(second.getState().quarantined).toEqual([expect.objectContaining({ title: 'bad' })]);
    });
  });
});
