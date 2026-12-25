import { type AiChange, pendingSuggestions } from '@/lib/ai-changes';
import type { EntityRows } from '@/lib/entities';
import { createLocalStore, type KeyValue } from '@/lib/local-store-core';
import { quadrantOf } from '@/lib/priority';
import { activePromise } from '@/lib/ready-by';
import { type ApiResult, createSyncEngine, type Fetched, RETRY_DELAYS_MS, rereadTaskFields, SEND_BATCH, type SyncApi } from '@/lib/sync-engine';
import type { Change } from '@/lib/sync-model';
import { type Task, todayTasks } from '@/lib/tasks';
import { isWaiting, knownPeople } from '@/lib/waiting';
import { habitCheckinId } from '@/lib/habits';
import { weeklyReviewId } from '@/lib/weekly-reviews';
import type { Settings } from '@/lib/settings';

const OWNER = '11111111-1111-4111-8111-111111111111';

function memoryKeyValue(): KeyValue & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (k) => structuredClone(data.get(k)),
    set: async (k, v) => {
      data.set(k, structuredClone(v));
    },
    update: async (k, fn) => {
      data.set(k, structuredClone(fn(structuredClone(data.get(k)))));
    },
    del: async (k) => {
      data.delete(k);
    },
  };
}

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

type Failed = { ok: false; network: boolean; message: string; status?: number };
type Sent = ApiResult<Partial<EntityRows>>;
type FetchedTasks = ApiResult<Fetched<Task>>;

/** A fake server: applies changes into `rows`, unless a scripted result is queued. */
function fakeApi() {
  const rows = new Map<string, Task>();
  /** Server-side updated_at per task, increasing with every write. */
  const updatedAt = new Map<string, string>();
  let clock = Date.parse('2026-12-14T08:00:00.000Z');
  const sent: string[][] = [];
  const scripted: (Sent | Failed | Deferred<Sent>)[] = [];
  /** Change ids the server refuses (like a constraint error): the whole batch rolls back. */
  const rejected = new Map<string, string>();
  const fetchScript: (FetchedTasks | Failed)[] = [];
  /** `since` of every fetch, in order (null = full fetch). */
  const fetches: (string | null)[] = [];
  let session = true;
  const api: SyncApi = {
    hasSession: async () => session,
    async applyChanges(changes: Change[]) {
      sent.push(changes.map((c) => c.id));
      const next = scripted.shift();
      const result = next && 'promise' in next ? await next.promise : next;
      if (result && !result.ok) return result;
      const refused = changes.find((c) => rejected.has(c.id));
      if (refused) return { ok: false, network: false, status: 400, message: rejected.get(refused.id) as string };
      for (const c of changes) {
        const f = c.fields as Record<string, never>;
        const existing = rows.get(c.row_id);
        const pick = <K extends keyof Task>(field: string, key: K, fallback: Task[K]): Task[K] =>
          f[field] !== undefined ? f[field] : (existing?.[key] ?? fallback);
        rows.set(c.row_id, {
          id: c.row_id,
          title: pick('title', 'title', ''),
          rawInput: pick('raw_input', 'rawInput', ''),
          dueDate: pick('due_date', 'dueDate', null),
          dueTime: pick('due_time', 'dueTime', null),
          important: pick('important', 'important', null),
          urgent: pick('urgent', 'urgent', null),
          startDate: pick('start_date', 'startDate', null),
          startTime: pick('start_time', 'startTime', null),
          durationMinutes: pick('duration_minutes', 'durationMinutes', null),
          listId: pick('list_id', 'listId', null),
          tagIds: pick('tag_ids', 'tagIds', []),
          parentId: pick('parent_id', 'parentId', null),
          checklist: pick('checklist', 'checklist', []),
          keywords: pick('keywords', 'keywords', []),
          completedAt: pick('completed_at', 'completedAt', null),
          deletedAt: pick('deleted_at', 'deletedAt', null),
          capturedAt: pick('captured_at', 'capturedAt', ''),
          boardStatus: pick('board_status', 'boardStatus', 'todo'),
          reminders: pick('reminders', 'reminders', []),
          repeatRule: pick('repeat_rule', 'repeatRule', null),
          repeatFrom: pick('repeat_from', 'repeatFrom', 'due'),
          repeatOf: pick('repeat_of', 'repeatOf', null),
          waitingFor: pick('waiting_for', 'waitingFor', null),
          followUpOn: pick('follow_up_on', 'followUpOn', null),
          followUpCount: pick('follow_up_count', 'followUpCount', 0),
          followedUpOn: pick('followed_up_on', 'followedUpOn', null),
          meetingNoteId: pick('meeting_note_id', 'meetingNoteId', null),
          sourceQuote: pick('source_quote', 'sourceQuote', null),
          captureKind: existing?.captureKind ?? (f.capture_kind === 'photo' ? 'photo' : null),
          projectId: pick('project_id', 'projectId', null),
          completedEstimateMinutes: pick('completed_estimate_minutes', 'completedEstimateMinutes', null),
          completedEstimateSource: pick('completed_estimate_source', 'completedEstimateSource', null),
          stuckDecidedAt: pick('stuck_decided_at', 'stuckDecidedAt', null),
          researchHint: pick('research_hint', 'researchHint', null),
          researchDismissedAt: pick('research_dismissed_at', 'researchDismissedAt', null),
          notes: pick('notes', 'notes', ''),
          fieldEditedAt: { ...existing?.fieldEditedAt, ...Object.fromEntries(Object.keys(f).map((k) => [k, c.edited_at])) },
          fieldSource: { ...existing?.fieldSource, ...Object.fromEntries(Object.keys(f).map((k) => [k, c.source])) },
        });
        clock += 1000;
        updatedAt.set(c.row_id, new Date(clock).toISOString());
      }
      const ids = new Set(changes.map((c) => c.row_id));
      return { ok: true, data: { task: [...rows.values()].filter((t) => ids.has(t.id)) } };
    },
    async fetchRows(entity, since) {
      // Folders and lists live on this fake server only as empty tables.
      if (entity !== 'task') return { ok: true, data: { rows: [], newest: null } } as never;
      fetches.push(since);
      const next = fetchScript.shift();
      if (next) return next as never;
      const picked = [...rows.values()].filter((t) =>
        since === null ? !t.deletedAt : Date.parse(updatedAt.get(t.id) as string) > Date.parse(since),
      );
      const stamps = picked.map((t) => updatedAt.get(t.id) as string).sort();
      return { ok: true, data: { rows: picked, newest: stamps.at(-1) ?? null } } as never;
    },
  };
  return {
    api,
    rows,
    sent,
    scripted,
    rejected,
    fetchScript,
    fetches,
    setSession: (v: boolean) => {
      session = v;
    },
  };
}

/** A uuid-shaped id for test number n (tag ids must be uuids, as on the server). */
const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function setup(now: () => Date = () => new Date(2026, 11, 14, 10, 0), { uuids = false } = {}) {
  const kv = memoryKeyValue();
  const store = createLocalStore(kv);
  const server = fakeApi();
  let n = 0;
  const newId = () => (uuids ? uuidOf(++n) : `id-${++n}`);
  const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now, newId });
  return { kv, store, server, sync };
}

const NETWORK_DOWN: Failed = { ok: false, network: true, message: 'TypeError: Failed to fetch' };
const SERVER_ERROR: Failed = { ok: false, network: false, message: 'permission denied' };
const NO_ROWS: FetchedTasks = { ok: true, data: { rows: [], newest: null } };

afterEach(() => {
  jest.useRealTimers();
});

describe('task sync', () => {
  it('stores a capture on the device before syncing, then syncs and clears it', async () => {
    const { store, server, sync } = setup();
    const send = deferred<Sent>();
    server.scripted.push(send);

    const taskId = await sync.capture('dentist tomorrow 3pm !!!');
    // Stored and visible while the send is still in flight.
    expect((await store.loadState(OWNER)).outbox).toHaveLength(1);
    expect(sync.getState().tasks).toEqual([
      expect.objectContaining({ id: taskId, title: 'dentist', dueDate: '2026-12-15', dueTime: '15:00', important: true, urgent: true, pending: true }),
    ]);
    expect(sync.getState().pendingCount).toBe(1);

    send.resolve({ ok: true, data: {} });
    await sync.sync();
    expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'idle', lastError: null });
    expect(sync.getState().tasks).toEqual([expect.objectContaining({ id: taskId, title: 'dentist', pending: false })]);
    expect((await store.loadState(OWNER)).outbox).toEqual([]);
    expect((await store.loadState(OWNER)).rows.task).toHaveLength(1);
  });

  it('saves what the date picker picked, unless the text names a date', async () => {
    const { sync } = setup();
    const picked = { due_date: '2026-12-20', due_time: '09:30', reminders: [{ minutes: 15 }], repeat_rule: 'DTSTART:20261220\nRRULE:FREQ=WEEKLY;INTERVAL=1', title: 'not this' };
    const a = await sync.capture('water plants', [], { picked });
    const b = await sync.capture('call Anna tomorrow', [], { picked });
    const byId = new Map(sync.getState().tasks.map((t) => [t.id, t]));
    expect(byId.get(a as string)).toMatchObject({ title: 'water plants', dueDate: '2026-12-20', dueTime: '09:30', reminders: [{ minutes: 15 }] });
    expect(byId.get(a as string)?.repeatRule).toContain('FREQ=WEEKLY');
    expect(byId.get(b as string)).toMatchObject({ title: 'call Anna', dueDate: '2026-12-15', dueTime: null, reminders: [] });
  });

  it('keeps a synced capture visible when the refetch fails, and retries the refetch', async () => {
    jest.useFakeTimers();
    const { store, server, sync } = setup();
    server.fetchScript.push(NETWORK_DOWN);
    await sync.ready;
    const states: number[] = [];
    sync.subscribe(() => states.push(sync.getState().tasks.length));

    await sync.capture('buy milk');
    await sync.sync();

    // Never a moment with the task missing from the screen.
    expect(states.every((n) => n === 1)).toBe(true);
    expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'offline' });
    expect(sync.getState().tasks).toEqual([expect.objectContaining({ title: 'buy milk', pending: false })]);
    expect((await store.loadState(OWNER)).rows.task).toEqual([expect.objectContaining({ title: 'buy milk' })]);

    // The failed refetch is retried even though nothing is queued.
    const fetch = jest.spyOn(server.api, 'fetchRows');
    await jest.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    expect(fetch.mock.calls.map(([entity]) => entity)).toEqual(['folder', 'list', 'tag', 'goal', 'project', 'task', 'ai_change', 'setting', 'meeting', 'day_plan', 'postponement', 'week_plan', 'meeting_note', 'time_entry', 'plan_day', 'ready_by_share', 'report_takeaway', 'weekly_review', 'task_attachment', 'habit', 'habit_checkin']); // one retry run
    expect(sync.getState().syncState).toBe('idle');
    sync.stop();
  });

  it('never replaces the stored snapshot with a reply that arrives after sign-out', async () => {
    const { store, server, sync } = setup();
    await sync.capture('keep me');
    await sync.sync();
    expect((await store.loadState(OWNER)).rows.task).toHaveLength(1);

    const reply = deferred<FetchedTasks>();
    const fetchSpy = jest.spyOn(server.api, 'fetchRows').mockReturnValueOnce(reply.promise as never);
    const running = sync.sync();
    while (fetchSpy.mock.calls.length === 0) await Promise.resolve(); // the fetch is now in flight
    sync.stop(); // signed out while the fetch is in flight
    server.setSession(false);
    reply.resolve(NO_ROWS); // anon sees nothing under RLS
    await running;

    expect((await store.loadState(OWNER)).rows.task).toEqual([expect.objectContaining({ title: 'keep me' })]);
  });

  it('does not save an empty snapshot when the session ends during the fetch', async () => {
    const { store, server, sync } = setup();
    await sync.capture('keep me');
    await sync.sync();

    jest.spyOn(server.api, 'fetchRows').mockImplementationOnce(async () => {
      server.setSession(false); // e.g. "Sign out everywhere" from another device
      return NO_ROWS as never;
    });
    await sync.sync();

    expect((await store.loadState(OWNER)).rows.task).toHaveLength(1);
    expect(sync.getState().tasks).toHaveLength(1);
    expect(sync.getState().syncState).toBe('offline');
    sync.stop();
  });

  it('two stores sharing the device storage (two tabs) never drop each other\'s changes', async () => {
    const kv = memoryKeyValue();
    const tabA = createLocalStore(kv);
    const tabB = createLocalStore(kv);
    const change = (id: string): Change => ({
      id, entity: 'task', row_id: id, edited_at: '2026-12-14T09:00:00.000Z', source: 'owner', fields: { title: id },
    });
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
      const first = createSyncEngine({
        ownerId: OWNER, store: createLocalStore(kv), api: server.api, newId,
        now: () => new Date('2026-12-14T10:00:00.000Z'),
      });
      const taskId = (await first.capture('buy milk')) as string;
      await first.update(taskId, { title: 'buy oat milk' });
      first.stop();

      const second = createSyncEngine({
        ownerId: OWNER, store: createLocalStore(kv), api: server.api, newId,
        now: () => new Date('2026-12-14T09:00:00.000Z'), // clock set back an hour
      });
      await second.update(taskId, { title: 'buy soy milk' });
      expect(second.getState().tasks[0].title).toBe('buy soy milk');
      const outbox = (await createLocalStore(kv).loadState(OWNER)).outbox;
      expect(Date.parse(outbox[2].edited_at)).toBeGreaterThan(Date.parse(outbox[1].edited_at));
      second.stop();
    });

    it('a new edit stays later than the synced stamp on that field', async () => {
      const kv = memoryKeyValue();
      const server = fakeApi();
      let clock = new Date('2026-12-14T10:00:00.000Z');
      let n = 0;
      const sync = createSyncEngine({
        ownerId: OWNER, store: createLocalStore(kv), api: server.api,
        now: () => clock, newId: () => `id-${++n}`,
      });
      const taskId = (await sync.capture('buy milk')) as string;
      await sync.complete(taskId, true);
      await sync.sync();
      sync.stop();

      // Relaunch with the clock behind the server's stamp: only the snapshot knows the stamp.
      clock = new Date('2026-12-14T08:00:00.000Z');
      const relaunched = createSyncEngine({
        ownerId: OWNER, store: createLocalStore(kv), api: server.api,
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

  it('sends a large backlog in batches of at most SEND_BATCH, in order', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    for (let i = 0; i < 2 * SEND_BATCH + 10; i += 1) await sync.capture(`task ${i}`);
    await sync.sync(); // the signed-out runs the captures started finish first
    server.setSession(true);
    await sync.sync();

    expect(server.sent.map((batch) => batch.length)).toEqual([SEND_BATCH, SEND_BATCH, 10]);
    expect(server.sent.flat()).toEqual(Array.from({ length: 2 * SEND_BATCH + 10 }, (_, i) => `id-${2 * i + 2}`));
    expect(sync.getState()).toMatchObject({ syncState: 'idle', pendingCount: 0 });
    sync.stop();
  });

  it('keeps the rest queued when a later batch fails on the network', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    for (let i = 0; i < SEND_BATCH + 5; i += 1) await sync.capture(`task ${i}`);
    await sync.sync(); // the signed-out runs the captures started finish first
    server.setSession(true);
    server.scripted.push({ ok: true, data: {} }, NETWORK_DOWN);
    await sync.sync();

    expect(server.sent.map((batch) => batch.length)).toEqual([SEND_BATCH, 5]);
    expect(sync.getState()).toMatchObject({ syncState: 'offline', pendingCount: 5 });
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
    const send = deferred<Sent>();
    server.scripted.push(send);

    await sync.capture('first');
    const running = sync.sync();
    await sync.capture('second'); // appended while the first batch is being sent

    send.resolve({ ok: true, data: {} });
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
    const first = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api });
    await first.capture('offline capture');
    first.stop();

    const second = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api });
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

  it('reopening a task also puts it back in To do (S-08)', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    const id = (await sync.capture('x')) as string;
    await sync.update(id, { board_status: 'doing' });
    expect(sync.getState().tasks[0].boardStatus).toBe('doing');
    await sync.complete(id, true);
    expect(sync.getState().tasks[0].boardStatus).toBe('doing');
    await sync.complete(id, false);
    expect(sync.getState().tasks[0]).toMatchObject({ completedAt: null, boardStatus: 'todo' });
    const last = (await store.loadState(OWNER)).outbox.at(-1);
    expect(last?.fields).toEqual({ completed_at: null, board_status: 'todo' });
    sync.stop();
  });

  it('reopens a task the device does not hold (an older search result, S-23)', async () => {
    const { server, sync } = setup();
    // Completed 3 weeks before "now": on the server only, outside the device's 7-day window.
    await server.api.applyChanges([
      {
        id: 'seed',
        entity: 'task',
        row_id: 'old',
        edited_at: '2026-11-23T10:00:00.000Z',
        source: 'owner',
        fields: { title: 'Faktura', raw_input: 'Faktura', captured_at: '2026-11-20T10:00:00.000Z', completed_at: '2026-11-23T10:00:00.000Z' },
      },
    ]);
    await sync.sync();
    expect(sync.getState().tasks.find((t) => t.id === 'old')).toBeUndefined();

    await sync.complete('old', false);
    await sync.sync();
    expect(server.rows.get('old')).toMatchObject({ completedAt: null, boardStatus: 'todo' });
    expect(sync.getState().tasks.find((t) => t.id === 'old')).toMatchObject({ title: 'Faktura', completedAt: null, pending: false });
    expect(sync.getState().pendingCount).toBe(0);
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
      const first = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api, newId: () => `id-${++n}` });
      await first.capture('bad');
      await first.sync();
      first.stop();
      const second = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api });
      await second.ready;
      expect(second.getState().quarantined).toEqual([expect.objectContaining({ title: 'bad' })]);
    });
  });
});

describe('device store upgrade from S-01', () => {
  const v1 = (name: string) => `kairos.tasks.${OWNER}.${name}`;
  function seedV1(kv: ReturnType<typeof memoryKeyValue>) {
    kv.data.set(v1('snapshot'), [
      {
        id: 't-old', title: 'old title', rawInput: 'old title', dueDate: null, dueTime: null, priority: 0,
        completedAt: null, deletedAt: null, capturedAt: '2026-12-13T09:00:00.000Z',
        fieldEditedAt: { title: '2026-12-13T09:00:00.000Z' },
      },
    ]);
    kv.data.set(v1('outbox'), [
      { id: 'c1', task_id: 't-old', edited_at: '2026-12-14T09:00:00.000Z', fields: { title: 'renamed offline' } },
    ]);
    kv.data.set(v1('quarantine'), [
      {
        change: { id: 'c2', task_id: 't-bad', edited_at: '2026-12-14T09:01:00.000Z', fields: { title: 'bad', raw_input: 'bad', captured_at: '2026-12-14T09:01:00.000Z' } },
        error: 'refused', at: '2026-12-14T09:02:00.000Z',
      },
    ]);
    kv.data.set(v1('meta'), { lastSyncedAt: '2026-12-14T08:00:00.000Z', lastError: null });
  }

  it('keeps the tasks, queued and refused changes, then removes the old keys', async () => {
    const kv = memoryKeyValue();
    seedV1(kv);
    const server = fakeApi();
    server.setSession(false);
    const sync = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api });
    await sync.ready;

    expect(sync.getState().tasks).toEqual([
      expect.objectContaining({ id: 't-old', title: 'renamed offline', pending: true, fieldSource: { title: 'owner' } }),
    ]);
    expect(sync.getState().quarantined).toEqual([expect.objectContaining({ changeId: 'c2', title: 'bad', isCapture: true })]);
    expect(sync.getState().lastSyncedAt).toBe('2026-12-14T08:00:00.000Z');
    expect([...kv.data.keys()].filter((k) => k.startsWith('kairos.tasks.'))).toEqual([]);

    server.setSession(true);
    await sync.sync();
    expect(server.sent[0]).toEqual(['c1']); // the same change id: a replay stays idempotent
    expect(server.rows.get('t-old')).toMatchObject({ title: 'renamed offline', fieldSource: { title: 'owner' } });
    expect(server.fetches[0]).toBeNull(); // no cursor yet: a full fetch
    sync.stop();
  });

  it('turns a queued S-01 priority into importance/urgency marks, which the server accepts', async () => {
    const kv = memoryKeyValue();
    kv.data.set(v1('outbox'), [
      // A capture made with "!high" on the S-01 app, and a later priority edit to "none".
      { id: 'c1', task_id: 't-new', edited_at: '2026-12-14T09:00:00.000Z', fields: { title: 'call bob', raw_input: 'call bob !high', captured_at: '2026-12-14T09:00:00.000Z', priority: 3 } },
      { id: 'c2', task_id: 't-old', edited_at: '2026-12-14T09:01:00.000Z', fields: { priority: 0 } },
    ]);
    kv.data.set(v1('quarantine'), [
      { change: { id: 'c3', task_id: 't-q', edited_at: '2026-12-14T09:02:00.000Z', fields: { priority: 2, important: false } }, error: 'refused', at: '2026-12-14T09:03:00.000Z' },
    ]);
    const store = createLocalStore(kv);
    const { outbox, quarantine } = await store.loadState(OWNER);

    expect(outbox.map((c) => c.fields)).toEqual([
      { title: 'call bob', raw_input: 'call bob !high', captured_at: '2026-12-14T09:00:00.000Z', important: true, urgent: true },
      { important: null, urgent: null },
    ]);
    expect(quarantine[0].change.fields).toEqual({ important: false }); // explicit marks win over priority
  });

  it('reruns from the old keys after a crash mid-upgrade, without duplicating changes', async () => {
    const kv = memoryKeyValue();
    seedV1(kv);
    const crashing: KeyValue = {
      ...kv,
      set: async (k, v) => {
        if (k === `kairos.sync.${OWNER}.meta`) throw new Error('crash before the upgrade finished');
        return kv.set(k, v);
      },
    };
    await expect(createLocalStore(crashing).loadState(OWNER)).rejects.toThrow('crash');
    expect(kv.data.has(v1('outbox'))).toBe(true); // old state untouched

    const state = await createLocalStore(kv).loadState(OWNER);
    expect(state.outbox.map((c) => c.id)).toEqual(['c1']);
    expect(state.quarantine.map((q) => q.change.id)).toEqual(['c2']);
    expect(state.rows.task.map((t) => t.id)).toEqual(['t-old']);
    expect(kv.data.has(v1('outbox'))).toBe(false);
  });

  it('counts pending changes for the sign-out warning before any engine ran', async () => {
    const kv = memoryKeyValue();
    seedV1(kv);
    expect(await createLocalStore(kv).hasPending(OWNER)).toBe(2);
  });
});

describe('incremental fetch', () => {
  it('fetches everything once, then only rows changed since the newest one seen', async () => {
    const { server, sync } = setup();
    await sync.capture('first');
    await sync.sync();
    await sync.capture('second');
    await sync.sync();

    // Captures start syncs of their own: only the very first fetch is a full one.
    const [first, ...later] = server.fetches;
    expect(first).toBeNull();
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((since) => typeof since === 'string')).toBe(true);
    // Each fetch starts from the newest server stamp seen so far.
    expect(later.at(-1)).toBe('2026-12-14T08:00:02.000Z'); // the second task's stamp
    expect(sync.getState().tasks.map((t) => t.title).sort()).toEqual(['first', 'second']);
    sync.stop();
  });

  it('merges a change made on another device and keeps the unchanged tasks', async () => {
    const { server, sync } = setup();
    const a = (await sync.capture('a')) as string;
    await sync.capture('b');
    await sync.sync();

    await server.api.applyChanges([
      { id: 'other', entity: 'task', row_id: a, edited_at: '2026-12-14T11:00:00.000Z', source: 'owner', fields: { title: 'a (edited elsewhere)' } },
    ]);
    await sync.sync();
    expect(server.fetches.at(-1)).not.toBeNull();
    expect(sync.getState().tasks.map((t) => t.title).sort()).toEqual(['a (edited elsewhere)', 'b']);
    sync.stop();
  });

  it('keeps the cursor when nothing changed', async () => {
    const { server, sync } = setup();
    await sync.capture('a');
    await sync.sync();
    await sync.sync();
    const [, second] = server.fetches;
    await sync.sync();
    expect(server.fetches[2]).toBe(second);
    sync.stop();
  });

  it('runs a full fetch again a day after the last one, and prunes old completed tasks', async () => {
    let clock = new Date(2026, 11, 14, 10, 0);
    const { server, sync } = setup(() => clock);
    const done = (await sync.capture('done long ago')) as string;
    await sync.capture('still open');
    await sync.complete(done, true);
    await sync.sync();
    expect(sync.getState().tasks).toHaveLength(2);

    clock = new Date(2026, 11, 22, 10, 0); // 8 days later
    await sync.sync();
    expect(server.fetches.at(-1)).toBeNull();
    expect(sync.getState().tasks.map((t) => t.title)).toEqual(['still open']);
    sync.stop();
  });
});

describe('phase 2 capture and refetch', () => {
  it('a capture sends only what the owner wrote, so empty fields stay free for the AI', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    await sync.capture('call bank');
    await sync.capture('report fri !!');
    const [plain, marked] = (await store.loadState(OWNER)).outbox;
    expect(Object.keys(plain.fields).sort()).toEqual(['captured_at', 'raw_input', 'title']);
    expect(marked.fields).toMatchObject({ title: 'report', due_date: '2026-12-18', important: true });
    expect(marked.fields).not.toHaveProperty('urgent');
    expect(marked.fields).not.toHaveProperty('due_time');
    sync.stop();
  });

  it('refetches everything once when the release fetches new columns', async () => {
    const kv = memoryKeyValue();
    const server = fakeApi();
    const meta = `kairos.sync.${OWNER}.meta`;
    kv.data.set(meta, {
      version: 2, lastSyncedAt: null, lastError: null,
      // A cursor from the previous release: fresh, but without `columns`.
      fetch: { task: { cursor: '2026-12-14T08:00:00.000Z', fullFetchedAt: new Date(2026, 11, 14, 9, 0).toISOString() } },
    });
    let n = 0;
    const sync = createSyncEngine({
      ownerId: OWNER, store: createLocalStore(kv), api: server.api,
      now: () => new Date(2026, 11, 14, 10, 0), newId: () => `id-${++n}`,
    });
    await sync.ready;
    // The server already has a task, so the full fetch yields a cursor.
    await server.api.applyChanges([
      { id: 'c', entity: 'task', row_id: 't', edited_at: '2026-12-14T08:00:00.000Z', source: 'owner', fields: { title: 't', raw_input: 't', captured_at: '2026-12-14T08:00:00.000Z' } },
    ]);
    await sync.sync();
    await sync.sync();
    expect(server.fetches[0]).toBeNull(); // full, despite a fresh cursor
    expect(server.fetches[1]).not.toBeNull(); // then incremental again
    sync.stop();
  });
});

describe('folders and lists', () => {
  it('captures into a list named with ~, or into the screen\'s list', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    const home = await sync.createList('Home');
    const work = await sync.createList('Work');
    const a = (await sync.capture('call plumber ~home tomorrow')) as string;
    const b = (await sync.capture('write report', [], { listId: work })) as string;
    const c = (await sync.capture('fix tap ~home', [], { listId: work })) as string; // ~ wins over the screen
    const d = (await sync.capture('a ~nosuchlist')) as string;
    const byId = new Map(sync.getState().tasks.map((t) => [t.id, t]));
    expect(byId.get(a)).toMatchObject({ title: 'call plumber', listId: home, dueDate: '2026-12-15' });
    expect(byId.get(b)?.listId).toBe(work);
    expect(byId.get(c)?.listId).toBe(home);
    expect(byId.get(d)).toMatchObject({ title: 'a ~nosuchlist', listId: null });
    sync.stop();
  });

  it('deleting a list moves its tasks to the Inbox first, and Undo restores both', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    const home = await sync.createList('Home');
    const t1 = (await sync.capture('one ~home')) as string;
    const t2 = (await sync.capture('two ~home')) as string;
    await sync.capture('elsewhere');
    const before = (await store.loadState(OWNER)).outbox.length;

    const moved = await sync.removeList(home);
    expect(moved.sort()).toEqual([t1, t2].sort());
    const added = (await store.loadState(OWNER)).outbox.slice(before);
    // Task moves are queued before the list's delete, so no device sees a task in a deleted list.
    expect(added.map((c) => [c.entity, Object.keys(c.fields)[0]])).toEqual([
      ['task', 'list_id'],
      ['task', 'list_id'],
      ['list', 'deleted_at'],
    ]);
    expect(sync.getState().tasks.filter((t) => t.listId === home)).toEqual([]);
    expect(sync.getState().lists.find((l) => l.id === home)?.deletedAt).not.toBeNull();

    await sync.restoreList(home, moved);
    expect(sync.getState().lists.find((l) => l.id === home)?.deletedAt).toBeNull();
    expect(sync.getState().tasks.filter((t) => t.listId === home).map((t) => t.id).sort()).toEqual([t1, t2].sort());
    sync.stop();
  });

  it('deleting a folder keeps its lists, outside any folder; Undo puts them back', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    const work = await sync.createFolder('Work');
    const admin = await sync.createList('Admin', work);
    const moved = await sync.removeFolder(work);
    expect(moved).toEqual([admin]);
    expect(sync.getState().lists.find((l) => l.id === admin)).toMatchObject({ folderId: null, deletedAt: null });
    await sync.restoreFolder(work, moved);
    expect(sync.getState().lists.find((l) => l.id === admin)?.folderId).toBe(work);
    expect(sync.getState().folders.find((f) => f.id === work)?.deletedAt).toBeNull();
    sync.stop();
  });

  it('stores folders and lists on the device and restores them on the next launch', async () => {
    const kv = memoryKeyValue();
    const server = fakeApi();
    server.setSession(false);
    const first = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api });
    await first.createFolder('Work');
    await first.createList('Home');
    first.stop();
    const second = createSyncEngine({ ownerId: OWNER, store: createLocalStore(kv), api: server.api });
    await second.ready;
    expect(second.getState().folders.map((f) => f.name)).toEqual(['Work']);
    expect(second.getState().lists.map((l) => l.name)).toEqual(['Home']);
    expect(second.getState().pendingCount).toBe(2);
    second.stop();
  });
});

describe('tags', () => {
  it('creates missing tags before the task that uses them, and reuses existing ones', async () => {
    const { store, server, sync } = setup(undefined, { uuids: true });
    server.setSession(false);
    const client = await sync.createTag('Client');
    const before = (await store.loadState(OWNER)).outbox.length;
    const id = (await sync.capture('draft offer #client #urgent-ish #Urgent-ish fri')) as string;

    const added = (await store.loadState(OWNER)).outbox.slice(before);
    expect(added.map((c) => c.entity)).toEqual(['tag', 'task']); // one new tag, queued first
    const newTag = added[0].row_id;
    expect(added[0].fields).toEqual({ name: 'urgent-ish' });
    expect(added[1].fields.tag_ids).toEqual([client, newTag]);

    const t = sync.getState().tasks.find((x) => x.id === id);
    expect(t).toMatchObject({ title: 'draft offer', tagIds: [client, newTag] });
    expect(sync.getState().tags.map((x) => x.name).sort()).toEqual(['Client', 'urgent-ish']);
    sync.stop();
  });

  it('saves an import in its order, as the owner, each task captured when it was made', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    await sync.importRows([
      { entity: 'list', id: 'l-1', fields: { name: 'Clients' } },
      { entity: 'tag', id: 'g-1', fields: { name: 'client' } },
      { entity: 'task', id: 't-1', fields: { title: 'Send offer', raw_input: 'Send offer', list_id: 'l-1', tag_ids: ['g-1'], important: true } },
      { entity: 'task', id: 't-2', fields: { title: 'Ask for PO', raw_input: 'Ask for PO', parent_id: 't-1', captured_at: '2026-11-02T08:00:00.000Z' } },
    ]);
    const outbox = (await store.loadState(OWNER)).outbox;
    expect(outbox.map((c) => [c.entity, c.row_id, c.source])).toEqual([
      ['list', 'l-1', 'owner'],
      ['tag', 'g-1', 'owner'],
      ['task', 't-1', 'owner'],
      ['task', 't-2', 'owner'],
    ]);
    expect(outbox[2].fields.captured_at).toBe(outbox[2].edited_at);
    expect(outbox[3].fields.captured_at).toBe('2026-11-02T08:00:00.000Z');
    expect(outbox[3].edited_at).not.toBe('2026-11-02T08:00:00.000Z');
    expect(sync.getState().tasks.find((t) => t.id === 't-2')).toMatchObject({ title: 'Ask for PO', parentId: 't-1' });
    expect(sync.getState().lists.map((l) => l.name)).toEqual(['Clients']);
    sync.stop();
  });

  it('sends no tag field for a capture without tags', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    await sync.capture('plain task');
    const [change] = (await store.loadState(OWNER)).outbox;
    expect(change.fields).not.toHaveProperty('tag_ids');
    sync.stop();
  });

  it('a deleted tag hides on its tasks and Undo brings it back, without touching the tasks', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    await sync.capture('a #home');
    const homeId = sync.getState().tags[0].id;
    const before = (await store.loadState(OWNER)).outbox.length;
    await sync.removeTag(homeId);
    await sync.restoreTag(homeId);
    const added = (await store.loadState(OWNER)).outbox.slice(before);
    expect(added.map((c) => c.entity)).toEqual(['tag', 'tag']);
    expect(sync.getState().tags[0].deletedAt).toBeNull();
    sync.stop();
  });
});

describe('subtasks', () => {
  it('captures a subtask under its parent, in the list it is given', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    const home = await sync.createList('Home');
    const parent = (await sync.capture('plan offsite', [], { listId: home })) as string;
    const child = (await sync.capture('book venue fri', [], { listId: home, parentId: parent })) as string;
    const t = sync.getState().tasks.find((x) => x.id === child);
    expect(t).toMatchObject({ title: 'book venue', parentId: parent, listId: home, dueDate: '2026-12-18' });
    const last = (await store.loadState(OWNER)).outbox.at(-1);
    expect(last?.fields).toMatchObject({ parent_id: parent, list_id: home });
    sync.stop();
  });

  it('deleting a parent deletes its subtasks first, and Undo restores them all', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    const parent = (await sync.capture('plan offsite')) as string;
    const a = (await sync.capture('a', [], { parentId: parent })) as string;
    const b = (await sync.capture('b', [], { parentId: parent })) as string;
    const gone = (await sync.capture('c', [], { parentId: parent })) as string;
    await sync.remove(gone); // already deleted: not part of the parent's Undo
    const before = (await store.loadState(OWNER)).outbox.length;

    const removed = await sync.remove(parent);
    expect(removed.sort()).toEqual([a, b].sort());
    const added = (await store.loadState(OWNER)).outbox.slice(before);
    expect(added.map((c) => c.row_id)).toEqual([...removed, parent]); // subtasks first
    const deleted = () => sync.getState().tasks.filter((t) => t.deletedAt !== null).map((t) => t.id).sort();
    expect(deleted()).toEqual([parent, a, b, gone].sort());

    await sync.restore(parent, removed);
    expect(deleted()).toEqual([gone]);
    sync.stop();
  });

  it('completing a parent leaves its subtasks open (the screen asks about them)', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    const parent = (await sync.capture('plan offsite')) as string;
    const a = (await sync.capture('a', [], { parentId: parent })) as string;
    await sync.complete(parent, true);
    const byId = new Map(sync.getState().tasks.map((t) => [t.id, t]));
    expect(byId.get(parent)?.completedAt).not.toBeNull();
    expect(byId.get(a)?.completedAt).toBeNull();
    sync.stop();
  });

  it('saves a checklist as one field', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    const id = (await sync.capture('pack')) as string;
    await sync.update(id, { checklist: [{ id: 'i1', text: 'passport', done: false }] });
    await sync.update(id, { checklist: [{ id: 'i1', text: 'passport', done: true }] });
    expect(sync.getState().tasks.find((t) => t.id === id)?.checklist).toEqual([{ id: 'i1', text: 'passport', done: true }]);
    sync.stop();
  });

  it('adds, removes and restores an attachment (S-15)', async () => {
    const { server, sync, store } = setup();
    server.setSession(false);
    const taskId = (await sync.capture('service the boiler')) as string;
    const id = await sync.addAttachment({ task_id: taskId, file_path: `${OWNER}/f1`, name: ' Gwarancja.pdf ', mime_type: 'application/pdf', size_bytes: 2000 });
    expect(sync.getState().attachments).toEqual([
      expect.objectContaining({ id, taskId, name: 'Gwarancja.pdf', sizeBytes: 2000, removedAt: null, pending: true }),
    ]);
    await sync.setAttachmentRemoved(id, true);
    expect(sync.getState().attachments[0].removedAt).not.toBeNull();
    await sync.setAttachmentRemoved(id, false);
    expect(sync.getState().attachments[0].removedAt).toBeNull();
    const queued = (await store.loadState(OWNER)).outbox.filter((c) => c.entity === 'task_attachment');
    expect(queued.map((c) => Object.keys(c.fields))).toEqual([['task_id', 'file_path', 'name', 'mime_type', 'size_bytes'], ['removed_at'], ['removed_at']]);
    sync.stop();
  });

  it('saves notes as one field (S-15)', async () => {
    const { server, sync } = setup();
    const id = (await sync.capture('call the plumber')) as string;
    expect(sync.getState().tasks.find((t) => t.id === id)?.notes).toBe('');
    await sync.update(id, { notes: 'Ask about the boiler' });
    await sync.update(id, { notes: 'Ask about the boiler\nhttps://example.com' });
    expect(sync.getState().tasks.find((t) => t.id === id)?.notes).toBe('Ask about the boiler\nhttps://example.com');
    await sync.sync();
    expect(server.rows.get(id)).toMatchObject({ notes: 'Ask about the boiler\nhttps://example.com', fieldSource: { notes: 'owner' } });
    sync.stop();
  });
});

describe('AI change log (S-04)', () => {
  const T1 = uuidOf(901);
  const base: Task = {
    id: T1, title: 'Call Bob about the invoice', rawInput: 'call bob re invoce', dueDate: null, dueTime: null,
    important: null, urgent: null, startDate: null, startTime: null, durationMinutes: null,
    listId: uuidOf(801), tagIds: [], parentId: null, checklist: [], keywords: ['invoice'], completedAt: null,
    deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '', capturedAt: '2026-12-14T09:00:00.000Z',
    fieldEditedAt: { title: '2026-12-14T09:01:00.000Z', list_id: '2026-12-14T09:01:00.000Z', keywords: '2026-12-14T09:01:00.000Z' },
    fieldSource: { title: 'ai', list_id: 'ai', keywords: 'ai' },
  };
  const log = (id: string, field: string, before: unknown, after: unknown, kind: AiChange['kind'] = 'applied'): AiChange => ({
    id, rowId: T1, field, before, after, confidence: 0.95, model: 'jev-1.14.0', kind, status: 'active', batchId: 'b1',
    createdAt: '2026-12-14T09:01:00.000Z', fieldEditedAt: {}, fieldSource: {},
  });

  /** An engine whose device copy already holds the task and its log (offline, so nothing is sent). */
  async function withLog(task: Task, changes: AiChange[]) {
    const store = createLocalStore(memoryKeyValue());
    await store.saveRows(OWNER, 'task', [task], '2026-12-14T09:02:00.000Z');
    await store.saveRows(OWNER, 'ai_change', changes, '2026-12-14T09:02:00.000Z');
    const server = fakeApi();
    server.setSession(false);
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now: () => new Date(2026, 11, 14, 10, 0), newId: () => `c-${++n}` });
    await sync.ready;
    return { sync, store };
  }

  it('undoes AI changes as owner edits and marks them undone', async () => {
    const { sync, store } = await withLog(base, [log('a1', 'title', 'call bob re invoce', base.title), log('a2', 'list_id', null, base.listId)]);
    const result = await sync.undoAi(['a1', 'a2']);
    expect(result).toEqual({ undone: ['a1', 'a2'], changedSince: [], deletedTaskIds: [] });
    const [task] = sync.getState().tasks;
    expect(task).toMatchObject({ title: 'call bob re invoce', listId: null, fieldSource: { title: 'owner', list_id: 'owner' } });
    expect(sync.getState().aiChanges.map((c) => [c.id, c.status])).toEqual([['a1', 'undone'], ['a2', 'undone']]);
    // One change for the task (both fields), then one per log row.
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.map((c) => [c.entity, c.row_id, c.fields])).toEqual([
      ['task', T1, { title: 'call bob re invoce', list_id: null }],
      ['ai_change', 'a1', { status: 'undone' }],
      ['ai_change', 'a2', { status: 'undone' }],
    ]);
    sync.stop();
  });

  it('leaves a field the owner changed since, and reports it', async () => {
    const edited = { ...base, title: 'Call Bob today', fieldSource: { ...base.fieldSource, title: 'owner' as const } };
    const { sync } = await withLog(edited, [log('a1', 'title', 'call bob re invoce', base.title)]);
    expect(await sync.undoAi(['a1'])).toEqual({ undone: [], changedSince: ['a1'], deletedTaskIds: [] });
    expect(sync.getState().tasks[0].title).toBe('Call Bob today');
    expect(sync.getState().aiChanges[0].status).toBe('active');
    expect(sync.getState().pendingCount).toBe(0);
    sync.stop();
  });

  it('dismisses every open suggestion on a task at once', async () => {
    const { sync } = await withLog(base, [
      log('s1', 'important', null, true, 'suggested'),
      log('s2', 'urgent', null, true, 'suggested'),
      log('a1', 'title', 'call bob re invoce', base.title),
    ]);
    await sync.dismissSuggestionsFor(T1);
    expect(sync.getState().aiChanges.map((c) => [c.id, c.status])).toEqual([
      ['s1', 'dismissed'],
      ['s2', 'dismissed'],
      ['a1', 'active'],
    ]);
    expect(sync.getState().tasks[0]).toMatchObject({ important: null, urgent: null });
    sync.stop();
  });

  it('accepts a suggestion as the owner\'s own value, and dismisses another', async () => {
    const { sync } = await withLog(base, [log('s1', 'important', null, true, 'suggested'), log('s2', 'urgent', null, true, 'suggested')]);
    expect(await sync.acceptSuggestion('s1')).toBe(true);
    await sync.dismissSuggestion('s2');
    expect(sync.getState().tasks[0]).toMatchObject({ important: true, urgent: null, fieldSource: { important: 'owner' } });
    expect(sync.getState().aiChanges.map((c) => [c.id, c.status])).toEqual([['s1', 'accepted'], ['s2', 'dismissed']]);
    expect(await sync.acceptSuggestion('s1')).toBe(false);
    sync.stop();
  });

  it('never accepts a merge suggestion as a field, and Dismiss all leaves it (S-16)', async () => {
    const merge = log('m1', 'merge', null, { into: 'other', title: 'Call Bob' }, 'suggested');
    const { sync, store } = await withLog(base, [merge, log('s1', 'important', null, true, 'suggested')]);
    expect(await sync.acceptSuggestion('m1')).toBe(false);
    await sync.dismissSuggestionsFor(T1);
    expect(sync.getState().aiChanges.map((c) => [c.id, c.status])).toEqual([['m1', 'active'], ['s1', 'dismissed']]);
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.map((c) => c.row_id)).toEqual(['s1']);
    sync.stop();
  });

  it('hides a suggestion once its field moved on, and will not accept it (review F2)', async () => {
    const tagA = uuidOf(701);
    const tagB = uuidOf(702);
    const tagC = uuidOf(703);
    const moved = { ...base, tagIds: [tagC], fieldSource: { ...base.fieldSource, tag_ids: 'owner' as const } };
    const { sync } = await withLog(moved, [log('s1', 'tag_ids', [], [tagA, tagB], 'suggested')]);
    expect(pendingSuggestions(sync.getState().aiChanges, sync.getState().tasks)).toEqual([]);
    expect(await sync.acceptSuggestion('s1')).toBe(false);
    expect(sync.getState().tasks[0].tagIds).toEqual([tagC]);
    sync.stop();
  });

  it('accepts a tag suggestion as an addition to the current tags (review F2)', async () => {
    const tagA = uuidOf(701);
    const tagB = uuidOf(702);
    const tagged = { ...base, tagIds: [tagA] };
    const { sync } = await withLog(tagged, [log('s1', 'tag_ids', [tagA], [tagA, tagB], 'suggested')]);
    expect(await sync.acceptSuggestion('s1')).toBe(true);
    expect([...sync.getState().tasks[0].tagIds].sort()).toEqual([tagA, tagB].sort());
    sync.stop();
  });
});

describe('Meeting tasks in the AI log (S-12)', () => {
  const T1 = uuidOf(951);
  const NOTE = uuidOf(952);
  const base: Task = {
    id: T1, title: 'Check pricing', rawInput: 'Tom will check pricing', dueDate: '2026-12-15', dueTime: null,
    important: null, urgent: null, startDate: null, startTime: null, durationMinutes: null, listId: uuidOf(801), tagIds: [],
    parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [],
    repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null,
    meetingNoteId: NOTE, sourceQuote: 'Tom will check pricing', captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '', capturedAt: '2026-12-14T09:00:00.000Z',
    fieldEditedAt: { title: '2026-12-14T09:00:00.000Z', list_id: '2026-12-14T09:01:00.000Z' }, fieldSource: { title: 'ai', list_id: 'ai' },
  };
  const log = (id: string, field: string, after: unknown, kind: AiChange['kind'] = 'suggested'): AiChange => ({
    id, rowId: T1, field, before: null, after, confidence: 0.5, model: 'claude-haiku-5-5', kind, status: 'active', batchId: NOTE,
    createdAt: '2026-12-14T09:00:00.000Z', fieldEditedAt: {}, fieldSource: {},
  });

  async function withLog(changes: AiChange[], task: Task = base) {
    const store = createLocalStore(memoryKeyValue());
    await store.saveRows(OWNER, 'task', [task], '2026-12-14T09:02:00.000Z');
    await store.saveRows(OWNER, 'ai_change', changes, '2026-12-14T09:02:00.000Z');
    const server = fakeApi();
    server.setSession(false);
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now: () => new Date(2026, 11, 14, 10, 0), newId: () => `c-${++n}` });
    await sync.ready;
    return { sync, store };
  }

  it('undoing a created task deletes it as the owner, and skips its other AI fields', async () => {
    const { sync, store } = await withLog([
      log('a1', 'created', { title: 'Check pricing' }, 'applied'),
      { ...log('a2', 'list_id', uuidOf(801), 'applied'), batchId: 'sort-1' },
    ]);
    expect(await sync.undoAi(['a1', 'a2'])).toEqual({ undone: ['a1', 'a2'], changedSince: [], deletedTaskIds: [T1] });
    expect(sync.getState().tasks[0]).toMatchObject({ listId: uuidOf(801), fieldSource: { deleted_at: 'owner' } });
    expect(sync.getState().tasks[0].deletedAt).not.toBeNull();
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.map((c) => [c.entity, Object.keys(c.fields)])).toEqual([
      ['task', ['deleted_at']],
      ['ai_change', ['status']],
      ['ai_change', ['status']],
    ]);
    // Deleted: nothing left to undo.
    expect(await sync.undoAi(['a1'])).toEqual({ undone: [], changedSince: [], deletedTaskIds: [] });
    sync.stop();
  });

  it('a created task the owner worked on is "changed since", not deleted', async () => {
    const created = () => [log('a1', 'created', { title: 'Check pricing' }, 'applied')];
    const edited = { ...base, title: 'Check pricing with Tom', fieldSource: { ...base.fieldSource, title: 'owner' as const } };
    const done = { ...base, completedAt: '2026-12-14T09:30:00.000Z' };
    for (const task of [edited, done]) {
      const { sync } = await withLog(created(), task);
      expect(await sync.undoAi(['a1'])).toEqual({ undone: [], changedSince: ['a1'], deletedTaskIds: [] });
      expect(sync.getState().tasks[0].deletedAt).toBeNull();
      sync.stop();
    }
    const { sync, store } = await withLog(created());
    await store.saveRows(OWNER, 'task', [base, { ...base, id: uuidOf(953), parentId: T1, meetingNoteId: null, sourceQuote: null }], '2026-12-14T09:03:00.000Z');
    sync.stop();
    const again = createSyncEngine({ ownerId: OWNER, store, api: fakeApi().api, now: () => new Date(2026, 11, 14, 10, 0), newId: () => 'c-x' });
    await again.ready;
    expect(await again.undoAi(['a1'])).toEqual({ undone: [], changedSince: ['a1'], deletedTaskIds: [] });
    again.stop();
  });

  it('Keep leaves the task as it is; Delete deletes it; both close the suggestion', async () => {
    const kept = await withLog([log('s1', 'keep', true)]);
    expect(await kept.sync.acceptSuggestion('s1')).toBe(true);
    expect(kept.sync.getState().tasks[0]).toMatchObject({ deletedAt: null, title: 'Check pricing' });
    expect(kept.sync.getState().aiChanges[0].status).toBe('accepted');
    const { outbox } = await kept.store.loadState(OWNER);
    expect(outbox.map((c) => c.entity)).toEqual(['ai_change']);
    kept.sync.stop();

    const gone = await withLog([log('s1', 'keep', true)]);
    expect(await gone.sync.deleteSuggestedTask('s1')).toEqual([]);
    expect(gone.sync.getState().tasks[0].deletedAt).not.toBeNull();
    expect(gone.sync.getState().aiChanges[0].status).toBe('accepted');
    expect(await gone.sync.deleteSuggestedTask('s1')).toBeNull();
    gone.sync.stop();
  });

  it('"Waiting for Anna?" accepted starts waiting with the manual follow-up rule', async () => {
    const { sync } = await withLog([log('s1', 'waiting_for', 'Anna')]);
    expect(await sync.acceptSuggestion('s1')).toBe(true);
    // Due tomorrow (15 Dec): sooner than +3 days (17 Dec).
    expect(sync.getState().tasks[0]).toMatchObject({ waitingFor: 'Anna', followUpOn: '2026-12-15', fieldSource: { waiting_for: 'owner', follow_up_on: 'owner' } });
    expect(sync.getState().aiChanges[0].status).toBe('accepted');
    sync.stop();
  });

  it('"Someone else\'s?" needs a name; the owner\'s choice wins over the AI\'s', async () => {
    const none = await withLog([log('s1', 'waiting_for', null)], { ...base, dueDate: null });
    expect(await none.sync.acceptSuggestion('s1')).toBe(false);
    expect(await none.sync.acceptSuggestion('s1', ' Tom ')).toBe(true);
    expect(none.sync.getState().tasks[0]).toMatchObject({ waitingFor: 'Tom', followUpOn: '2026-12-17' });
    none.sync.stop();
  });
});

describe('Pasted meeting notes and Re-read (S-12)', () => {
  /** A server that confirms every change and holds nothing (meeting notes are not tasks). */
  function noteApi() {
    let online = false;
    const sent: Change[] = [];
    const processNote = jest.fn(async (_id: string) => true);
    const api: SyncApi = {
      hasSession: async () => online,
      async applyChanges(changes) {
        sent.push(...changes);
        return { ok: true, data: {} };
      },
      fetchRows: async () => ({ ok: true, data: { rows: [], newest: null } }) as never,
      processNote,
    };
    return { api, sent, processNote, goOnline: () => (online = true) };
  }

  it('saves a paste on the device while offline, and asks for it to be read once the server has it', async () => {
    const { api, sent, processNote, goOnline } = noteApi();
    const store = createLocalStore(memoryKeyValue());
    const sync = createSyncEngine({ ownerId: OWNER, store, api, now: () => new Date(2026, 11, 20, 15, 30), newId: () => 'note-1' });
    const id = await sync.pasteNote({ title: '  ', day: '2026-12-20', text: 'Tom will check pricing' });
    expect(id).toBe('note-1');
    expect(sync.getState().meetingNotes).toEqual([
      expect.objectContaining({ id: 'note-1', origin: 'paste', title: 'Meeting notes', status: 'pending', pending: true }),
    ]);
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.map((c) => [c.entity, c.fields])).toEqual([
      ['meeting_note', { origin: 'paste', started_at: new Date(2026, 11, 20, 15, 30).toISOString(), summary: 'Tom will check pricing' }],
    ]);
    await sync.sync();
    expect(processNote).not.toHaveBeenCalled(); // offline: nothing sent, nothing to read yet

    goOnline();
    await sync.sync();
    expect(sent.map((c) => c.row_id)).toEqual(['note-1']);
    expect(processNote.mock.calls).toEqual([['note-1']]);
    sync.stop();
  });

  it('a paste for an earlier day starts at midday, and is read once', async () => {
    const { api, processNote, goOnline } = noteApi();
    goOnline();
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store: createLocalStore(memoryKeyValue()), api, now: () => new Date(2026, 11, 20, 15, 30), newId: () => `id-${++n}` });
    const id = await sync.pasteNote({ title: 'Supplier call', day: '2026-12-18', text: 'notes' });
    expect(sync.getState().meetingNotes[0]).toMatchObject({ startedAt: new Date(2026, 11, 18, 12, 0).toISOString(), title: 'Supplier call' });
    await sync.sync();
    await sync.sync();
    expect(processNote).toHaveBeenCalledTimes(1);
    expect(id).toBe('id-1');
    sync.stop();
  });

  it('Re-read adds ticked items as the owner\'s tasks, someone else\'s as waiting-for', async () => {
    const item = { title: 'Check pricing', quote: 'Tom will check pricing by Friday', owner: 'other' as const, people: ['Tom'], dueDate: '2026-12-26', confidence: 0.9, existingTaskId: null };
    expect(rereadTaskFields(item, 'note-1', '2026-12-20T10:00:00.000Z', '2026-12-20')).toEqual({
      title: 'Check pricing',
      raw_input: 'Tom will check pricing by Friday',
      captured_at: '2026-12-20T10:00:00.000Z',
      meeting_note_id: 'note-1',
      source_quote: 'Tom will check pricing by Friday',
      due_date: '2026-12-26',
      waiting_for: 'Tom',
      follow_up_on: '2026-12-23',
    });
    // Mine, and unclear ones: the owner's task, no waiting.
    expect(rereadTaskFields({ ...item, owner: 'unclear', quote: '', dueDate: null }, 'note-1', '2026-12-20T10:00:00.000Z', '2026-12-20')).toEqual({
      title: 'Check pricing',
      raw_input: 'Check pricing',
      captured_at: '2026-12-20T10:00:00.000Z',
      meeting_note_id: 'note-1',
    });

    const { sync, store } = setup(() => new Date(2026, 11, 20, 10, 0));
    const ids = await sync.addMeetingTasks('note-1', [item, { ...item, title: 'Book a room', owner: 'me', people: [] }]);
    expect(ids).toHaveLength(2);
    const tasks = sync.getState().tasks;
    expect(tasks.find((t) => t.title === 'Check pricing')).toMatchObject({ waitingFor: 'Tom', followUpOn: '2026-12-23', meetingNoteId: 'note-1', fieldSource: { waiting_for: 'owner' } });
    expect(tasks.find((t) => t.title === 'Book a room')).toMatchObject({ waitingFor: null, meetingNoteId: 'note-1' });
    // Owner changes only: no AI log rows.
    expect((await store.loadState(OWNER)).outbox.every((c) => c.entity === 'task' && c.source === 'owner')).toBe(true);
    sync.stop();
  });
});

describe('Hours, meetings and day plans (S-05)', () => {
  it('queues settings, meetings and the day plan and shows them at once', async () => {
    const { server, sync } = setup();
    server.setSession(false); // keep the changes queued, to inspect them
    expect(sync.getState().settings).toMatchObject({ id: OWNER, workStart: '08:00', workEnd: '17:00' });
    await sync.setHours({ work_end: '16:00' });
    const meetingId = await sync.addMeeting({ planDate: '2026-12-14', startsAt: '10:00', endsAt: '11:00', title: 'Standup' });
    await sync.saveDayPlan('2026-12-14', { task_order: [uuidOf(1)], approved_at: '2026-12-14T09:00:00.000Z' });
    await sync.saveDayPlan('2026-12-14', { pins: { [uuidOf(1)]: '15:00' } });
    await sync.removeMeeting(meetingId);
    const state = sync.getState();
    expect(state.settings).toMatchObject({ workEnd: '16:00' });
    expect(state.meetings).toEqual([expect.objectContaining({ id: meetingId, title: 'Standup', deletedAt: expect.any(String) })]);
    expect(state.dayPlans).toHaveLength(1);
    expect(state.dayPlans[0]).toMatchObject({
      planDate: '2026-12-14',
      taskOrder: [uuidOf(1)],
      pins: { [uuidOf(1)]: '15:00' },
      approvedAt: '2026-12-14T09:00:00.000Z',
    });
    expect(state.pendingCount).toBe(5);
    sync.stop();
  });
});

describe('Capture with removed AI preview chips (S-04)', () => {
  it('saves the removed fields as the owner\'s choice, unless the text sets them', async () => {
    const { server, sync } = setup();
    const id = (await sync.capture('call bob !!', [], { declined: { list_id: null, tag_ids: ['T-1'], important: null } })) as string;
    await sync.sync();
    expect(server.rows.get(id)).toMatchObject({
      listId: null,
      tagIds: ['T-1'],
      important: true, // from the text's !!
      fieldSource: { list_id: 'owner', tag_ids: 'owner', important: 'owner' },
    });
    sync.stop();
  });
});

describe('Sort with AI on request (S-04)', () => {
  it('syncs first, sorts only tasks the server has, then syncs the result down', async () => {
    const { server, sync } = setup();
    const synced = await sync.capture('buy milk');
    await sync.sync();
    server.setSession(false); // the next capture stays on the device
    const local = await sync.capture('call mum');
    const sortNow = jest.fn(async () => ({ ok: true as const, sorted: 1, failed: 0, busy: 0 }));
    server.api.sortNow = sortNow;
    const fetchesBefore = server.fetches.length;
    server.setSession(true);
    const outcome = await sync.sortWithAi([synced as string, local as string]);
    expect(outcome).toEqual({ ok: true, sorted: 1, failed: 0, busy: 0 });
    // The sync before sorting sent the second capture too, so both are sorted.
    expect(sortNow.mock.calls).toEqual([[[synced, local]]]);
    expect(server.fetches.length).toBeGreaterThan(fetchesBefore);
    sync.stop();
  });

  it('says why when nothing can be sorted (offline, or no AI here)', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    const id = (await sync.capture('buy milk')) as string;
    expect(await sync.sortWithAi([id])).toEqual({ ok: false, message: 'AI sorting is not available here.' });
    server.api.sortNow = jest.fn(async () => ({ ok: true as const, sorted: 0, failed: 0, busy: 0 }));
    const outcome = await sync.sortWithAi([id]);
    expect(outcome.ok).toBe(false);
    expect(server.api.sortNow).not.toHaveBeenCalled();
    sync.stop();
  });

  it('a server failure is reported, not thrown', async () => {
    const { server, sync } = setup();
    const id = (await sync.capture('buy milk')) as string;
    await sync.sync();
    server.api.sortNow = jest.fn(async () => {
      throw new Error('boom');
    });
    expect(await sync.sortWithAi([id])).toEqual({ ok: false, message: 'boom' });
    sync.stop();
  });
});

describe('AI sorting after sync (S-04)', () => {
  /** Lets fire-and-forget promises settle. */
  const settle = async () => {
    for (let i = 0; i < 200; i++) await Promise.resolve();
  };

  it('asks the server to sort new captures once they are saved, then syncs again for the result', async () => {
    const { server, sync } = setup();
    const sort = deferred<boolean>();
    const sortTasks = jest.fn(() => sort.promise);
    server.api.sortTasks = sortTasks;
    const taskId = await sync.capture('buy milk');
    await sync.sync();
    expect(sortTasks.mock.calls).toEqual([[[taskId]]]);
    const fetchesBefore = server.fetches.length;
    sort.resolve(true);
    await settle();
    // A fetch after the sort, so the AI's changes reach the device.
    expect(server.fetches.length).toBeGreaterThan(fetchesBefore);
    sync.stop();
  });

  it('does not ask for edits of existing tasks', async () => {
    const { server, sync } = setup();
    const taskId = await sync.capture('buy milk');
    await sync.sync();
    const sortTasks = jest.fn(async () => true);
    server.api.sortTasks = sortTasks;
    await sync.update(taskId as string, { title: 'buy oat milk' });
    await sync.sync();
    await settle();
    expect(sortTasks).not.toHaveBeenCalled();
    sync.stop();
  });

  it('a failed sort request changes nothing on the device (the server sweep retries)', async () => {
    const { server, sync } = setup();
    server.api.sortTasks = jest.fn(async () => {
      throw new Error('offline');
    });
    await sync.capture('buy milk');
    await sync.sync();
    const fetchesBefore = server.fetches.length;
    await settle();
    expect(server.fetches.length).toBe(fetchesBefore);
    expect(sync.getState()).toMatchObject({ pendingCount: 0, syncState: 'idle', lastError: null });
    expect(sync.getState().tasks).toEqual([expect.objectContaining({ title: 'buy milk', pending: false })]);
    sync.stop();
  });
});

describe('Week plan (S-09)', () => {
  it("queues the approval on the owner's row and shows it at once", async () => {
    const { server, sync } = setup();
    server.setSession(false); // keep the changes queued, to inspect them
    expect(sync.getState().weekPlan).toBeNull();
    await sync.saveWeekPlan({
      first_day: '2026-12-15',
      approved_at: '2026-12-14T18:00:00.000Z',
      task_ids: [uuidOf(1), uuidOf(2), uuidOf(1)],
      left_out: [uuidOf(2)],
    });
    await sync.saveWeekPlan({ left_out: [] });
    const state = sync.getState();
    expect(state.weekPlan).toMatchObject({
      id: OWNER,
      firstDay: '2026-12-15',
      approvedAt: '2026-12-14T18:00:00.000Z',
      taskIds: [uuidOf(1), uuidOf(2)],
      leftOut: [],
      pending: true,
    });
    expect(state.pendingCount).toBe(2);
    sync.stop();
  });

  it('stamps a weekly review opened and finished on the week\'s shared id, each once (S-27)', async () => {
    const { server, sync } = setup();
    server.setSession(false);
    await sync.saveWeeklyReview('2027-01-04', { opened_at: '2027-01-10T17:05:00.000Z' });
    await sync.saveWeeklyReview('2027-01-04', { opened_at: '2027-01-11T08:00:00.000Z' });
    await sync.saveWeeklyReview('2027-01-04', { finished_at: '2027-01-10T17:20:00.000Z' });
    const [review] = sync.getState().weeklyReviews;
    expect(review).toMatchObject({
      id: weeklyReviewId(OWNER, '2027-01-04'),
      weekStart: '2027-01-04',
      openedAt: '2027-01-10T17:05:00.000Z',
      finishedAt: '2027-01-10T17:20:00.000Z',
      summarisedAt: null,
      pending: true,
    });
    sync.stop();
  });

  it('creates a habit from today and checks it in on the day\'s shared id (S-24)', async () => {
    // The default clock is Monday 14 Dec 2026, 10:00.
    const { server, sync } = setup(undefined, { uuids: true });
    server.setSession(false); // keep the changes queued, to inspect them
    const id = await sync.createHabit({ name: '  Read  ', schedule: { kind: 'daily' }, target: 2 });
    expect(id).not.toBeNull();
    const habitId = id as string;
    expect(sync.getState().habits).toEqual([
      expect.objectContaining({ id: habitId, name: 'Read', target: 2, schedules: [{ from: '2026-12-14', kind: 'daily', target: 2 }], pending: true }),
    ]);
    expect(await sync.createHabit({ name: '   ', schedule: { kind: 'daily' } })).toBeNull();

    expect(await sync.setHabitCount(habitId, '2026-12-14', 1)).toBe(true);
    expect(await sync.setHabitCount(habitId, '2026-12-14', 2)).toBe(true);
    expect(sync.getState().habitCheckins).toEqual([
      expect.objectContaining({ id: habitCheckinId(OWNER, habitId, '2026-12-14'), habitId, day: '2026-12-14', count: 2 }),
    ]);
    // Before the habit starts, or after today: refused on the device.
    expect(await sync.setHabitCount(habitId, '2026-12-13', 1)).toBe(false);
    expect(await sync.setHabitCount(habitId, '2026-12-15', 1)).toBe(false);
    sync.stop();
  });

  it('sets a habit\'s schedule and archives it from today, keeping the past (S-24)', async () => {
    const { server, sync } = setup(undefined, { uuids: true });
    server.setSession(false);
    const habitId = (await sync.createHabit({ name: 'Gym', schedule: { kind: 'weekdays', days: [1, 3, 5] } })) as string;
    await sync.setHabitSchedule(habitId, { kind: 'weekly', per_week: 3 });
    expect(sync.getState().habits[0].schedules).toEqual([{ from: '2026-12-14', kind: 'weekly', per_week: 3, target: 1 }]);
    await sync.setHabitArchived(habitId, true);
    expect(sync.getState().habits[0].schedules).toEqual([{ from: '2026-12-14', kind: 'paused', resume: { kind: 'weekly', per_week: 3, target: 1 } }]);
    await sync.setHabitArchived(habitId, false);
    expect(sync.getState().habits[0].schedules).toEqual([{ from: '2026-12-14', kind: 'weekly', per_week: 3, target: 1 }]);
    // A new target starts from today (review F2): the schedule in force today takes it.
    await sync.updateHabit(habitId, { target: 4 });
    expect(sync.getState().habits[0]).toMatchObject({ target: 4, schedules: [{ from: '2026-12-14', kind: 'weekly', per_week: 3, target: 4 }] });
    await sync.setHabitSchedule(habitId, { kind: 'daily' });
    expect(sync.getState().habits[0].schedules).toEqual([{ from: '2026-12-14', kind: 'daily', target: 4 }]);
    await sync.setHabitDeleted(habitId, true);
    expect(sync.getState().habits[0].deletedAt).not.toBeNull();
    expect(await sync.setHabitCount(habitId, '2026-12-14', 1)).toBe(false);
    sync.stop();
  });
});

describe('Repeating tasks (S-10)', () => {
  // The default clock is Monday 14 Dec 2026, 10:00.
  const T = uuidOf(801);
  const SUB = uuidOf(802);
  const LIST = uuidOf(803);
  const RULE = 'DTSTART:20261214\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH';
  const row = (over: Partial<Task>): Task => ({
    id: T, title: 'gym', rawInput: 'gym', dueDate: '2026-12-14', dueTime: '18:00',
    important: true, urgent: null, startDate: null, startTime: null, durationMinutes: 60,
    listId: LIST, tagIds: [], parentId: null, checklist: [{ id: 'c1', text: 'towel', done: true }],
    keywords: [], completedAt: null, deletedAt: null, boardStatus: 'doing',
    reminders: [{ minutes: 15 }], repeatRule: RULE, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
    capturedAt: '2026-12-01T09:00:00.000Z',
    fieldEditedAt: { list_id: '2026-12-01T09:00:05.000Z', important: '2026-12-01T09:00:00.000Z' },
    fieldSource: { list_id: 'ai', important: 'owner', duration_minutes: 'owner', repeat_rule: 'owner' },
    ...over,
  });

  async function seeded(rows: Task[]) {
    const s = setup(undefined, { uuids: true });
    for (const r of rows) s.server.rows.set(r.id, r);
    await s.sync.sync();
    s.server.setSession(false); // keep new changes queued, to inspect them
    return s;
  }

  it('completing creates the next copy with copied fields, an unchecked checklist and open subtasks', async () => {
    const { store, sync } = await seeded([
      row({}),
      row({ id: SUB, title: 'stretch', rawInput: 'stretch', parentId: T, dueDate: null, dueTime: null, repeatRule: null, reminders: [], checklist: [], completedAt: '2026-12-14T08:00:00.000Z' }),
    ]);
    const result = await sync.complete(T, true);
    expect(result).toMatchObject({ nextDue: '2026-12-17' });
    const tasks = new Map(sync.getState().tasks.map((t) => [t.id, t]));
    expect(tasks.get(T)?.completedAt).not.toBeNull();
    const copy = tasks.get(result.spawnedId as string);
    expect(copy).toMatchObject({
      title: 'gym', dueDate: '2026-12-17', dueTime: '18:00', important: true, durationMinutes: 60, listId: LIST,
      checklist: [{ id: 'c1', text: 'towel', done: false }], reminders: [{ minutes: 15 }],
      repeatRule: RULE, repeatFrom: 'due', repeatOf: T, completedAt: null, boardStatus: 'todo',
    });
    // The list the AI chose stays the AI's; what the owner set stays the owner's.
    expect(copy?.fieldSource).toMatchObject({ list_id: 'ai', important: 'owner', due_date: 'owner' });
    expect(result.subtaskIds).toHaveLength(1);
    expect(tasks.get(result.subtaskIds![0])).toMatchObject({ title: 'stretch', parentId: copy?.id, repeatOf: SUB, completedAt: null });

    // Subtask copies, then the copy, then the completion, stored together.
    const outbox = (await store.loadState(OWNER)).outbox;
    expect(outbox.at(-1)).toMatchObject({ row_id: T, fields: { completed_at: expect.any(String) } });
    const at = (id: string | undefined) => outbox.findIndex((c) => c.row_id === id);
    expect(at(result.subtaskIds![0])).toBeLessThan(at(copy?.id));
    expect(outbox.find((c) => c.row_id === copy?.id && c.source === 'ai')?.fields).toEqual({ list_id: LIST });
    sync.stop();
  });

  it('keeps the next copy in the project, as the owner\'s choice (S-25)', async () => {
    const PROJECT = uuidOf(805);
    const { sync } = await seeded([
      row({ projectId: PROJECT }),
      // An old link of its own, from before it became a subtask: the copy does not carry it.
      row({ id: SUB, title: 'stretch', parentId: T, dueDate: null, repeatRule: null, projectId: uuidOf(806) }),
    ]);
    const { spawnedId, subtaskIds } = await sync.complete(T, true);
    const tasks = new Map(sync.getState().tasks.map((t) => [t.id, t]));
    expect(tasks.get(spawnedId as string)).toMatchObject({ projectId: PROJECT, fieldSource: { project_id: 'owner' } });
    // The subtask copy follows its parent.
    expect(tasks.get(subtaskIds![0])?.projectId).toBeNull();
    sync.stop();
  });

  it('the next copy carries the notes (S-15)', async () => {
    const { store, sync } = await seeded([row({ notes: 'Bring the blue towel' })]);
    const { spawnedId } = await sync.complete(T, true);
    expect(sync.getState().tasks.find((t) => t.id === spawnedId)?.notes).toBe('Bring the blue towel');
    const sent = (await store.loadState(OWNER)).outbox.find((c) => c.row_id === spawnedId && c.source === 'owner');
    expect(sent?.fields).toMatchObject({ notes: 'Bring the blue towel' });
    sync.stop();
  });

  it('a copy of a task without notes sends none', async () => {
    const { store, sync } = await seeded([row({})]);
    const { spawnedId } = await sync.complete(T, true);
    const sent = (await store.loadState(OWNER)).outbox.find((c) => c.row_id === spawnedId && c.source === 'owner');
    expect(sent?.fields).not.toHaveProperty('notes');
    sync.stop();
  });

  it('stores the estimate in force on the completed task, never on the next copy (S-26)', async () => {
    const { sync } = await seeded([row({})]);
    const { spawnedId } = await sync.complete(T, true);
    const tasks = new Map(sync.getState().tasks.map((t) => [t.id, t]));
    expect(tasks.get(T)).toMatchObject({ completedEstimateMinutes: 60, completedEstimateSource: 'owner' });
    expect(tasks.get(spawnedId as string)).toMatchObject({ completedEstimateMinutes: null, completedEstimateSource: null });
    sync.stop();
  });

  it('Undo removes the copy and its subtasks and reopens the original; completing again makes one copy', async () => {
    const { sync } = await seeded([row({}), row({ id: SUB, title: 'stretch', parentId: T, dueDate: null, repeatRule: null })]);
    const first = await sync.complete(T, true);
    const removed = await sync.remove(first.spawnedId as string);
    expect(removed).toEqual(first.subtaskIds);
    await sync.update(T, { completed_at: null, board_status: 'doing' });
    const live = () => sync.getState().tasks.filter((t) => t.repeatOf === T && !t.deletedAt);
    expect(live()).toHaveLength(0);
    expect(sync.getState().tasks.find((t) => t.id === T)).toMatchObject({ completedAt: null, boardStatus: 'doing' });

    const second = await sync.complete(T, true);
    expect(second.spawnedId).toBeDefined();
    expect(live()).toHaveLength(1);

    // Reopened and completed again while the copy lives: no second copy.
    await sync.complete(T, false);
    expect(await sync.complete(T, true)).toEqual({});
    expect(live()).toHaveLength(1);
    sync.stop();
  });

  it('makes no copy past the end date, and none for a task that does not repeat', async () => {
    const ending = row({ repeatRule: 'DTSTART:20261214\nRRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=20261220' });
    const plain = row({ id: uuidOf(804), repeatRule: null });
    const { sync } = await seeded([ending, plain]);
    expect(await sync.complete(T, true)).toEqual({ ended: true });
    expect(await sync.complete(plain.id, true)).toEqual({});
    expect(sync.getState().tasks.filter((t) => t.repeatOf !== null)).toHaveLength(0);
    sync.stop();
  });

  it('from completion: the next copy is due one interval after today', async () => {
    const { sync } = await seeded([row({ dueDate: '2026-12-01', repeatRule: 'DTSTART:20261201\nRRULE:FREQ=DAILY;INTERVAL=3', repeatFrom: 'completion' })]);
    expect(await sync.complete(T, true)).toMatchObject({ nextDue: '2026-12-17' });
    sync.stop();
  });

  it('a waiting copy still waits on the same person, with a fresh follow-up and no history (S-11)', async () => {
    const monthly = 'DTSTART:20261214\nRRULE:FREQ=MONTHLY;INTERVAL=1';
    const { store, sync } = await seeded([
      row({ repeatRule: monthly, waitingFor: 'Anna', followUpOn: '2026-12-10', followUpCount: 2, followedUpOn: '2026-12-08' }),
    ]);
    const result = await sync.complete(T, true);
    const copy = sync.getState().tasks.find((t) => t.id === result.spawnedId);
    // Due 14 Jan; the follow-up is the default: three days from today, before the due date.
    expect(copy).toMatchObject({ dueDate: '2027-01-14', waitingFor: 'Anna', followUpOn: '2026-12-17', followUpCount: 0, followedUpOn: null });
    const sent = (await store.loadState(OWNER)).outbox.find((c) => c.row_id === result.spawnedId && c.source === 'owner');
    expect(sent?.fields).not.toHaveProperty('follow_up_count');
    sync.stop();
  });

  it('a copy is not sent to AI sorting', async () => {
    const { server, sync } = await seeded([row({})]);
    server.api.sortTasks = jest.fn(async () => true);
    server.setSession(true);
    await sync.complete(T, true);
    await sync.sync();
    expect(server.api.sortTasks).not.toHaveBeenCalled();
    sync.stop();
  });
});

describe('Quick add repeats and reminders (S-10)', () => {
  it('sends a written repeat and reminder as owner fields', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    await sync.capture('Standup every weekday at 9:30 remind 5m');
    const [change] = (await store.loadState(OWNER)).outbox;
    expect(change).toMatchObject({
      source: 'owner',
      fields: {
        title: 'Standup',
        due_date: '2026-12-15',
        due_time: '09:30',
        repeat_rule: 'DTSTART:20261215\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR',
        reminders: [{ minutes: 5 }],
      },
    });
    sync.stop();
  });
});

describe('Quick add waiting for (S-11)', () => {
  it('sends who it waits on and the follow-up as owner fields', async () => {
    const { store, server, sync } = setup();
    server.setSession(false);
    await sync.capture('Budget from Anna waiting for Anna follow up in 2 days');
    await sync.capture('Report waiting for Ben Nowak');
    const [budget, report] = (await store.loadState(OWNER)).outbox;
    expect(budget).toMatchObject({ source: 'owner', fields: { title: 'Budget from Anna', waiting_for: 'Anna', follow_up_on: '2026-12-16' } });
    // No follow-up written: the default, three days on.
    expect(report).toMatchObject({ fields: { title: 'Report', waiting_for: 'Ben Nowak', follow_up_on: '2026-12-17' } });
    sync.stop();
  });
});

describe('rows stored before a release', () => {
  it('reads a task and settings saved before S-11 as not waiting, with the default follow-up time', async () => {
    const store = createLocalStore(memoryKeyValue());
    // As a device stored them before S-11: no waiting fields, no follow-up time.
    const old = {
      id: 't-old', title: 'pay invoice', rawInput: 'pay invoice', dueDate: '2026-12-14', dueTime: null, startDate: null, startTime: null,
      important: false, urgent: false, durationMinutes: null, listId: null, tagIds: [], parentId: null, checklist: [], keywords: [],
      completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null,
      capturedAt: '2026-12-14T09:00:00.000Z', fieldEditedAt: {}, fieldSource: {},
    } as unknown as Task;
    const oldSettings = {
      id: OWNER, workStart: '09:00', workEnd: '17:00', bestStart: '09:00', bestEnd: '12:00', workDays: [1, 2, 3, 4, 5],
      timeZone: 'Europe/Warsaw', fieldEditedAt: {}, fieldSource: {},
    } as unknown as Settings;
    await store.saveRows(OWNER, 'task', [old], '2026-12-14T09:02:00.000Z');
    await store.saveRows(OWNER, 'setting', [oldSettings], '2026-12-14T09:02:00.000Z');
    const server = fakeApi();
    server.setSession(false);
    const now = new Date(2026, 11, 14, 10, 0);
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now: () => now, newId: () => 'n-1' });
    await sync.ready;

    const { tasks, settings } = sync.getState();
    expect(tasks[0]).toMatchObject({ waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null });
    expect(isWaiting(tasks[0])).toBe(false);
    expect(todayTasks(tasks, now).map((t) => t.id)).toEqual(['t-old']);
    expect(knownPeople(tasks)).toEqual([]);
    expect(settings.followUpTime).toBe('09:00');
    sync.stop();
  });
});

describe('Shared ready-by dates (S-20)', () => {
  const A = uuidOf(2001);
  const range = { early: '2026-12-29', late: '2026-12-31', confidence: 'medium' as const };

  it('records a promise once per range, and withdrawing brings the earlier one back', async () => {
    const clock = { now: new Date(Date.UTC(2026, 11, 21, 9)) };
    const store = createLocalStore(memoryKeyValue());
    const server = fakeApi();
    server.setSession(false);
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now: () => clock.now, newId: () => uuidOf(2050 + ++n) });
    await sync.ready;
    const promise = () => activePromise(A, sync.getState().readyByShares);

    const first = await sync.shareReadyBy(A, range);
    expect(first.created).toBe(true);
    expect(promise()).toMatchObject({ id: first.id, taskId: A, earlyOn: '2026-12-29', lateOn: '2026-12-31', confidence: 'medium' });
    // Copying the same range in the other language is the same promise.
    expect(await sync.shareReadyBy(A, range)).toEqual({ id: first.id, created: false });
    expect((await store.loadState(OWNER)).outbox).toHaveLength(1);

    clock.now = new Date(Date.UTC(2026, 11, 22, 9));
    const second = await sync.shareReadyBy(A, { ...range, late: '2027-01-04' });
    expect(promise()?.id).toBe(second.id);
    await sync.withdrawShare(second.id);
    expect(promise()?.id).toBe(first.id);
    await sync.withdrawShare(first.id);
    expect(promise()).toBeNull();
    // A withdrawn range can be shared again.
    expect((await sync.shareReadyBy(A, range)).created).toBe(true);
    sync.stop();
  });
});

describe('Two quick copies (S-20)', () => {
  it('make one promise, and a failed save does not block the next', async () => {
    const store = createLocalStore(memoryKeyValue());
    const server = fakeApi();
    server.setSession(false);
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, newId: () => uuidOf(2100 + ++n) });
    await sync.ready;
    const A = uuidOf(2001);
    const range = { early: '2026-12-29', late: '2026-12-31', confidence: 'medium' as const };

    const append = jest.spyOn(store, 'appendChange').mockRejectedValueOnce(new Error('disk full'));
    await expect(sync.shareReadyBy(A, range)).rejects.toThrow('disk full');
    append.mockRestore();

    const [first, second] = await Promise.all([sync.shareReadyBy(A, range), sync.shareReadyBy(A, range)]);
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
    expect(sync.getState().readyByShares).toHaveLength(1);
    sync.stop();
  });
});

describe('Timers and time answers (S-19)', () => {
  const A = uuidOf(1901);
  const B = uuidOf(1902);
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 21, h, m));

  async function engine(clock: { now: Date }) {
    const store = createLocalStore(memoryKeyValue());
    const server = fakeApi();
    server.setSession(false);
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now: () => clock.now, newId: () => uuidOf(1950 + ++n) });
    await sync.ready;
    return { sync, store };
  }

  it('starting a timer on another task stops the running one in the same step', async () => {
    const clock = { now: at(9) };
    const { sync, store } = await engine(clock);
    expect(await sync.startTimer(A)).toEqual({});
    clock.now = at(9, 25);
    expect(await sync.startTimer(B)).toEqual({ stopped: { taskId: A, minutes: 25 } });
    const entries = sync.getState().timeEntries;
    expect(entries.map((e) => [e.taskId, e.endedAt])).toEqual([
      [A, at(9, 25).toISOString()],
      [B, null],
    ]);
    // Starting the running task's timer again does nothing.
    expect(await sync.startTimer(B)).toEqual({});
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.map((c) => [c.entity, Object.keys(c.fields).sort()])).toEqual([
      ['time_entry', ['kind', 'started_at', 'task_id']],
      ['time_entry', ['ended_at']],
      ['time_entry', ['kind', 'started_at', 'task_id']],
    ]);
    sync.stop();
  });

  it('stopping a long run counts 4 hours, or the real time the owner enters', async () => {
    const clock = { now: at(8) };
    const { sync } = await engine(clock);
    await sync.startTimer(A);
    clock.now = at(22);
    expect(await sync.stopTimer()).toEqual({ taskId: A, minutes: 240 });
    // "Keep 4 h": the run ends at the 4-hour mark, as on completion.
    expect(sync.getState().timeEntries.find((e) => e.taskId === A)?.endedAt).toBe(at(12).toISOString());
    await sync.startTimer(B);
    clock.now = at(23, 30);
    expect(await sync.stopTimer({ realMinutes: 50 })).toEqual({ taskId: B, minutes: 50 });
    expect(sync.getState().timeEntries.find((e) => e.taskId === B)?.minutes).toBe(50);
    expect(await sync.stopTimer()).toBeNull();
    sync.stop();
  });

  it('completing a task stops its timer (or a subtask\'s) and reports the timer total', async () => {
    const clock = { now: at(9) };
    const { sync } = await engine(clock);
    const id = (await sync.capture('Fix the boiler')) as string;
    await sync.logTime(id, 99); // An answer is not timer time.
    await sync.startTimer(id);
    clock.now = at(9, 25);
    expect(await sync.complete(id, true)).toEqual({ timerMinutes: 25 });
    expect(sync.getState().timeEntries.find((e) => e.kind === 'timer')?.endedAt).toBe(at(9, 25).toISOString());
    // Undo leaves the stopped run; completing again adds nothing.
    await sync.complete(id, false);
    expect(await sync.complete(id, true)).toEqual({ timerMinutes: 25 });

    const parent = (await sync.capture('Move house')) as string;
    const child = (await sync.capture('Pack books', [], { parentId: parent })) as string;
    await sync.startTimer(child);
    clock.now = at(10);
    expect(await sync.complete(parent, true)).toEqual({});
    expect(sync.getState().timeEntries.filter((e) => e.kind === 'timer' && e.endedAt === null)).toEqual([]);

    // A forgotten timer ends at the 4-hour mark.
    const other = (await sync.capture('Write report')) as string;
    await sync.startTimer(other);
    clock.now = at(23);
    expect(await sync.complete(other, true)).toEqual({ timerMinutes: 240, timerCapped: true });
    expect(sync.getState().timeEntries.find((e) => e.taskId === other)?.endedAt).toBe(at(14).toISOString());

    // No timer time: nothing extra.
    const plain = (await sync.capture('Call Anna')) as string;
    expect(await sync.complete(plain, true)).toEqual({});
    sync.stop();
  });

  it('completing stores the estimate it would have been planned with (S-26)', async () => {
    const clock = { now: at(9) };
    const { sync, store } = await engine(clock);
    const LIST_ID = uuidOf(1990);
    const snapshot = (id: string) => {
      const t = sync.getState().tasks.find((x) => x.id === id);
      return [t?.completedEstimateMinutes, t?.completedEstimateSource];
    };

    // The owner's length.
    const own = (await sync.capture('Write the brief')) as string;
    await sync.update(own, { duration_minutes: 45 });
    await sync.complete(own, true);
    expect(snapshot(own)).toEqual([45, 'owner']);
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.at(-1)?.fields).toEqual({
      completed_at: expect.any(String),
      completed_estimate_minutes: 45,
      completed_estimate_source: 'owner',
    });

    // Neither a length nor history: the default.
    const plain = (await sync.capture('Call Anna', [], { listId: LIST_ID })) as string;
    await sync.complete(plain, true);
    expect(snapshot(plain)).toEqual([30, 'default']);

    // Three similar timed tasks in the list: their estimate (median of 40, 50, 60).
    for (const minutes of [40, 50, 60]) {
      const done = (await sync.capture(`Invoice ${minutes}`, [], { listId: LIST_ID })) as string;
      await sync.logTime(done, minutes);
      await sync.complete(done, true);
    }
    const learned = (await sync.capture('Invoice Kowalski', [], { listId: LIST_ID })) as string;
    // Its own timer does not change its snapshot.
    await sync.startTimer(learned);
    clock.now = at(11);
    expect(await sync.complete(learned, true)).toEqual({ timerMinutes: 120 });
    expect(snapshot(learned)).toEqual([50, 'learned']);

    // Reopening leaves the snapshot alone; completing again writes it afresh.
    await sync.complete(own, false);
    expect((await store.loadState(OWNER)).outbox.at(-1)?.fields).toEqual({ completed_at: null, board_status: 'todo' });
    expect(snapshot(own)).toEqual([45, 'owner']);
    await sync.update(own, { duration_minutes: 20 });
    await sync.complete(own, true);
    expect(snapshot(own)).toEqual([20, 'owner']);

    // Completing a task that is already done sends no new snapshot.
    await sync.complete(own, true);
    expect(Object.keys((await store.loadState(OWNER)).outbox.at(-1)?.fields ?? {})).toEqual(['completed_at']);
    sync.stop();
  });

  it('stopping a named run does nothing once another run is the running one', async () => {
    const clock = { now: at(9) };
    const { sync } = await engine(clock);
    await sync.startTimer(A);
    const first = sync.getState().timeEntries[0].id;
    clock.now = at(9, 10);
    await sync.startTimer(B);
    clock.now = at(9, 20);
    expect(await sync.stopTimer({ id: first, realMinutes: 50 })).toBeNull();
    expect(sync.getState().timeEntries.find((e) => e.taskId === B)?.endedAt).toBeNull();
    const second = sync.getState().timeEntries.find((e) => e.taskId === B)!.id;
    expect(await sync.stopTimer({ id: second })).toEqual({ taskId: B, minutes: 10 });
    sync.stop();
  });

  it('logs an answer; minutes outside 1–1440 are refused', async () => {
    const { sync } = await engine({ now: at(10) });
    expect(await sync.logTime(A, 45)).toBe(true);
    expect(await sync.logTime(A, 0)).toBe(false);
    expect(await sync.logTime(A, 2000)).toBe(false);
    expect(sync.getState().timeEntries).toEqual([
      expect.objectContaining({ taskId: A, kind: 'answer', minutes: 45, endedAt: null, pending: true }),
    ]);
    sync.stop();
  });
});

describe('Projects and goals (S-25)', () => {
  /** Offline, so every change stays queued and shows as the device applies it. */
  function offline() {
    const clock = { at: new Date(2026, 11, 14, 10, 0) };
    const s = setup(() => clock.at, { uuids: true });
    s.server.setSession(false);
    const project = (id: string) => s.sync.getState().projects.find((p) => p.id === id);
    const task = (id: string) => s.sync.getState().tasks.find((t) => t.id === id);
    return { ...s, clock, project, task };
  }
  const iso = (d: Date) => d.toISOString();

  it('creates a goal and a project in it, and captures a task into the project', async () => {
    const { sync, clock, project, task } = offline();
    const goalId = await sync.createGoal({ name: ' New office ', targetOn: '2027-06-30' });
    clock.at = new Date(2026, 11, 14, 10, 1);
    const id = await sync.createProject({ name: 'Move', goalId, deadlineOn: '2027-01-29' });
    expect(sync.getState().goals).toEqual([expect.objectContaining({ id: goalId, name: 'New office', targetOn: '2027-06-30' })]);
    expect(project(id)).toMatchObject({
      name: 'Move', goalId, deadlineOn: '2027-01-29', startedAt: iso(clock.at), lastCompletedAt: null, completedAt: null, deletedAt: null,
    });
    const taskId = (await sync.capture('pack boxes', [], { projectId: id })) as string;
    expect(task(taskId)).toMatchObject({ projectId: id, fieldSource: { project_id: 'owner' } });
    sync.stop();
  });

  it('completing leaves the tasks open; Undo keeps the stalled clock, reopening restarts it', async () => {
    const { sync, clock, project, task } = offline();
    const started = iso(clock.at);
    const id = await sync.createProject({ name: 'Move' });
    const taskId = (await sync.capture('pack boxes', [], { projectId: id })) as string;

    clock.at = new Date(2026, 11, 20, 10, 0);
    await sync.completeProject(id);
    expect(project(id)).toMatchObject({ completedAt: iso(clock.at), startedAt: started });
    expect(task(taskId)?.completedAt).toBeNull();

    clock.at = new Date(2026, 11, 20, 10, 1);
    await sync.undoCompleteProject(id);
    expect(project(id)).toMatchObject({ completedAt: null, startedAt: started });

    clock.at = new Date(2026, 11, 21, 10, 0);
    await sync.completeProject(id);
    clock.at = new Date(2027, 0, 11, 10, 0);
    await sync.reopenProject(id);
    expect(project(id)).toMatchObject({ completedAt: null, startedAt: iso(clock.at) });
    sync.stop();
  });

  it('deleting a project is one change and keeps its links, so Undo brings all of them back', async () => {
    const { sync, clock, project, task } = offline();
    const id = await sync.createProject({ name: 'Move' });
    const taskId = (await sync.capture('pack boxes', [], { projectId: id })) as string;
    const before = sync.getState().pendingCount;
    clock.at = new Date(2026, 11, 14, 10, 1);
    await sync.removeProject(id);
    expect(sync.getState().pendingCount).toBe(before + 1);
    expect(project(id)?.deletedAt).toBe(iso(clock.at));
    expect(task(taskId)?.projectId).toBe(id);
    clock.at = new Date(2026, 11, 14, 10, 2);
    await sync.restoreProject(id);
    expect(project(id)?.deletedAt).toBeNull();
    sync.stop();
  });

  it('links several tasks at once, and puts each back where it was', async () => {
    const { sync, clock, task } = offline();
    const [a, b] = [await sync.createProject({ name: 'A' }), await sync.createProject({ name: 'B' })];
    const first = (await sync.capture('one', [], { projectId: a })) as string;
    const second = (await sync.capture('two')) as string;
    clock.at = new Date(2026, 11, 14, 10, 1);
    await sync.linkTasks([first, second].map((taskId) => ({ taskId, projectId: b })));
    expect([task(first)?.projectId, task(second)?.projectId]).toEqual([b, b]);
    clock.at = new Date(2026, 11, 14, 10, 2);
    await sync.linkTasks([{ taskId: first, projectId: a }, { taskId: second, projectId: null }]);
    expect([task(first)?.projectId, task(second)?.projectId]).toEqual([a, null]);
    sync.stop();
  });

  it('marks tasks of an active project for screens only: nothing stored or sent carries it', async () => {
    const { sync, clock, store, server, task } = offline();
    const tick = (minute: number) => (clock.at = new Date(2026, 11, 14, 10, minute));
    const quadrant = (id: string) => quadrantOf(task(id) as Task, clock.at).quadrant;
    const id = await sync.createProject({ name: 'Move' });
    const loose = (await sync.capture('buy printer paper')) as string;
    const parent = (await sync.capture('pack boxes', [], { projectId: id })) as string;
    const sub = (await sync.capture('buy tape', [], { parentId: parent })) as string;
    const quadrants = () => [loose, parent, sub].map(quadrant);
    expect(quadrants()).toEqual([4, 2, 2]);

    tick(1);
    await sync.completeProject(id);
    expect(quadrants()).toEqual([4, 4, 4]);
    tick(2);
    await sync.reopenProject(id);
    expect(quadrants()).toEqual([4, 2, 2]);
    tick(3);
    await sync.removeProject(id);
    expect(quadrants()).toEqual([4, 4, 4]);
    tick(4);
    await sync.restoreProject(id);
    await sync.update(parent, { due_date: '2026-12-14', repeat_rule: 'DTSTART:20261214\nRRULE:FREQ=DAILY;INTERVAL=1' });
    expect(quadrant(parent)).toBe(1);
    tick(5);
    const copy = (await sync.complete(parent, true))?.spawnedId as string;
    expect(task(copy)).toMatchObject({ projectId: id, important: null, inActiveProject: true });

    expect(JSON.stringify(await store.loadState(OWNER))).not.toContain('inActiveProject');
    server.setSession(true);
    await sync.sync();
    expect(JSON.stringify([await store.loadState(OWNER), [...server.rows.values()]])).not.toContain('inActiveProject');
    sync.stop();
  });

  it('completes, reopens, deletes and restores a goal without touching its projects', async () => {
    const { sync, clock, project } = offline();
    const goalId = await sync.createGoal({ name: 'New office' });
    const id = await sync.createProject({ name: 'Move', goalId });
    const goal = () => sync.getState().goals.find((g) => g.id === goalId);
    const tick = (minute: number) => (clock.at = new Date(2026, 11, 14, 10, minute));
    tick(1);
    await sync.completeGoal(goalId);
    expect(goal()?.completedAt).toBe(iso(clock.at));
    tick(2);
    await sync.reopenGoal(goalId);
    expect(goal()?.completedAt).toBeNull();
    tick(3);
    await sync.removeGoal(goalId);
    expect(goal()?.deletedAt).toBe(iso(clock.at));
    tick(4);
    await sync.restoreGoal(goalId);
    expect(goal()?.deletedAt).toBeNull();
    expect(project(id)?.goalId).toBe(goalId);
    sync.stop();
  });
});

describe('AI tool changes in the AI log (S-18)', () => {
  const PARENT = uuidOf(961);
  const CHILD = uuidOf(962);
  const MADE = uuidOf(963);
  const BATCH = uuidOf(964);
  const AT = '2026-12-14T09:00:00.000Z';
  const DELETED = '2026-12-14T09:30:00.000+00:00';
  const task = (id: string, extra: Partial<Task> = {}): Task => ({
    id, title: `task ${id}`, rawInput: `task ${id}`, dueDate: null, dueTime: null,
    important: null, urgent: null, startDate: null, startTime: null, durationMinutes: null, listId: null, tagIds: [],
    parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [],
    repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null,
    meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '', capturedAt: AT,
    fieldEditedAt: { title: AT, raw_input: AT, captured_at: AT }, fieldSource: { title: 'owner', raw_input: 'owner', captured_at: 'owner' },
    ...extra,
  });
  const log = (id: string, rowId: string, field: string, before: unknown, after: unknown): AiChange => ({
    id, rowId, field, before, after, confidence: null, model: 'agent', kind: 'applied', status: 'active', batchId: BATCH,
    createdAt: AT, clientId: 'tool-1', clientName: 'Claude Code', fieldEditedAt: {}, fieldSource: {},
  });

  async function withLog(tasks: Task[], changes: AiChange[]) {
    const store = createLocalStore(memoryKeyValue());
    await store.saveRows(OWNER, 'task', tasks, '2026-12-14T09:40:00.000Z');
    await store.saveRows(OWNER, 'ai_change', changes, '2026-12-14T09:40:00.000Z');
    const server = fakeApi();
    server.setSession(false);
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store, api: server.api, now: () => new Date(2026, 11, 14, 10, 0), newId: () => `c-${++n}` });
    await sync.ready;
    return sync;
  }

  it('undoing a task a tool deleted also brings back the subtasks the same call deleted', async () => {
    const sync = await withLog(
      [task(PARENT, { deletedAt: DELETED }), task(CHILD, { parentId: PARENT, deletedAt: DELETED })],
      [log('d1', PARENT, 'deleted_at', null, DELETED), log('d2', CHILD, 'deleted_at', null, DELETED)],
    );
    expect(await sync.undoAi(['d1'])).toEqual({ undone: ['d1', 'd2'], changedSince: [], deletedTaskIds: [] });
    expect(sync.getState().tasks.map((t) => [t.id, t.deletedAt])).toEqual([[PARENT, null], [CHILD, null]]);
  });

  it('a task a tool created can be undone until someone edits it; the AI sort does not count', async () => {
    const sorted = task(MADE, { listId: uuidOf(801), fieldEditedAt: { title: AT, raw_input: AT, captured_at: AT, list_id: '2026-12-14T09:01:00.000Z' }, fieldSource: { title: 'owner', raw_input: 'owner', captured_at: 'owner', list_id: 'ai' } });
    const created = log('c1', MADE, 'created', null, { title: 'task' });
    expect((await (await withLog([sorted], [created])).undoAi(['c1'])).deletedTaskIds).toEqual([MADE]);

    const edited = task(MADE, { title: 'renamed', fieldEditedAt: { title: '2026-12-14T09:20:00.000Z', raw_input: AT, captured_at: AT } });
    expect(await (await withLog([edited], [created])).undoAi(['c1'])).toEqual({ undone: [], changedSince: ['c1'], deletedTaskIds: [] });
  });
});

describe('Photo capture (S-14)', () => {
  function photoApi() {
    let online = false;
    const sent: Change[] = [];
    const readPhoto = jest.fn(async (_id: string) => true);
    const api: SyncApi = {
      hasSession: async () => online,
      async applyChanges(changes) {
        sent.push(...changes);
        return { ok: true, data: {} };
      },
      fetchRows: async () => ({ ok: true, data: { rows: [], newest: null } }) as never,
      readPhoto,
    };
    return { api, sent, readPhoto, goOnline: () => (online = true) };
  }

  it('saves a photo capture with the note as typed, marked as a photo, into the list it was captured in', async () => {
    const { api } = photoApi();
    const store = createLocalStore(memoryKeyValue());
    const sync = createSyncEngine({ ownerId: OWNER, store, api, now: () => new Date(2026, 11, 23, 9, 0), newId: () => 'task-1' });
    expect(await sync.capturePhoto('  boiler   service tomorrow ', { listId: 'list-1' })).toBe('task-1');
    const { outbox } = await store.loadState(OWNER);
    expect(outbox.map((c) => c.fields)).toEqual([
      { title: 'boiler service tomorrow', raw_input: 'boiler service tomorrow', captured_at: new Date(2026, 11, 23, 9, 0).toISOString(), capture_kind: 'photo', list_id: 'list-1' },
    ]);
    expect(sync.getState().tasks[0]).toMatchObject({ title: 'boiler service tomorrow', captureKind: 'photo', dueDate: null });
    sync.stop();
  });

  it('with no note, the title is "Photo from <day>"', async () => {
    const sync = createSyncEngine({ ownerId: OWNER, store: createLocalStore(memoryKeyValue()), api: photoApi().api, now: () => new Date(2026, 11, 23, 9, 0), newId: () => 'task-1' });
    await sync.capturePhoto('');
    expect(sync.getState().tasks[0]).toMatchObject({ title: 'Photo from 23 Dec', rawInput: 'Photo from 23 Dec' });
    sync.stop();
  });

  it('asks for each photo to read once its row reaches the server, and only once', async () => {
    const { api, readPhoto, goOnline } = photoApi();
    let n = 0;
    const sync = createSyncEngine({ ownerId: OWNER, store: createLocalStore(memoryKeyValue()), api, now: () => new Date(2026, 11, 23, 9, 0), newId: () => `id-${++n}` });
    const taskId = await sync.capturePhoto('letter');
    const file = { task_id: taskId, name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 10 };
    await sync.addAttachment({ ...file, file_path: `${OWNER}/p1`, read_mode: 'new' }, 'att-1');
    await sync.addAttachment({ ...file, file_path: `${OWNER}/p2` }, 'att-2');
    await sync.addAttachment({ ...file, file_path: `${OWNER}/p3`, read_mode: 'add' }, 'att-3');
    await sync.sync();
    expect(readPhoto).not.toHaveBeenCalled(); // offline: nothing on the server yet

    goOnline();
    await sync.sync();
    await sync.sync();
    expect(readPhoto.mock.calls).toEqual([['att-1'], ['att-3']]);
    sync.stop();
  });
});
