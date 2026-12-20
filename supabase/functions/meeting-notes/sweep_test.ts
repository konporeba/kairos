import assert from 'node:assert/strict';

import { ProviderError } from '../_shared/jev.ts';
import { type WisprClient, type WisprMeeting, type WisprMeetingRef, WisprAuthExpired } from '../_shared/wispr.ts';
import type { ExtractInput } from './extract.ts';
import {
  type Connection,
  dayIn,
  fitBytes,
  type ImportItem,
  isSettled,
  type NewNote,
  type NoteRow,
  processNotes,
  sweepOwner,
  type SweepDeps,
} from './sweep.ts';

const NOW = new Date('2026-12-20T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const OWNER = 'owner-1';

function ref(id: string, o: Partial<WisprMeetingRef> & { endedMinutesAgo?: number } = {}): WisprMeetingRef {
  const ended = o.endedMinutesAgo ?? 60;
  return {
    id,
    title: `Meeting ${id}`,
    startedAt: minutesAgo(ended + 30),
    endedAt: minutesAgo(ended),
    shareLink: `https://wispr.test/${id}`,
    finalized: true,
    modifiedAt: null,
    shared: false,
    ...o,
  };
}

type World = {
  conn: Connection | null;
  refs: WisprMeetingRef[];
  /** Pages of search results (by index); defaults to all refs on one page. */
  pages?: WisprMeetingRef[][];
  saved: Map<string, NewNote>;
  pending: NoteRow[];
  searches: { since: string; cursor?: string }[];
  gets: string[];
  participantCalls: string[];
  checkedCalls: { through: string; ownerName: string | null }[];
  failures: number;
  claims: { limit: number; ids?: string[] }[];
  extracted: ExtractInput[];
  imported: { noteId: string; items: ImportItem[]; model: string }[];
  failed: { noteId: string; error: string }[];
  attempts: Map<string, number>;
};

function world(o: Partial<World> = {}): World {
  return {
    conn: { status: 'connected', connectedAt: minutesAgo(24 * 60), checkedThrough: null, ownerName: 'Owner Example', failures: 0 },
    refs: [],
    saved: new Map(),
    pending: [],
    searches: [],
    gets: [],
    participantCalls: [],
    checkedCalls: [],
    failures: 0,
    claims: [],
    extracted: [],
    imported: [],
    failed: [],
    attempts: new Map(),
    ...o,
  };
}

type Behaviour = {
  wispr?: () => Promise<WisprClient>;
  search?: (w: World, q: { since: string; cursor?: string }) => Promise<{ meetings: WisprMeetingRef[]; nextCursor?: string }>;
  extract?: (input: ExtractInput) => Promise<{ model: string; items: { title: string; quote: string; owner: 'me' | 'other' | 'unclear'; people: string[]; dueDate: string | null; confidence: number }[] }>;
  clock?: () => Date;
  /** Wispr refuses these meetings (getMeeting throws). */
  unfetchable?: string[];
};

function deps(w: World, b: Behaviour = {}): SweepDeps {
  const client: WisprClient = {
    async searchMeetings(q) {
      w.searches.push(q);
      if (b.search) return b.search(w, q);
      if (w.pages) {
        const i = q.cursor ? Number(q.cursor) : 0;
        return { meetings: w.pages[i], ...(i + 1 < w.pages.length ? { nextCursor: String(i + 1) } : {}) };
      }
      return { meetings: w.refs };
    },
    async getMeeting(id) {
      w.gets.push(id);
      if (b.unfetchable?.includes(id)) throw new ProviderError('wispr', `MCP error: meeting ${id} not found`);
      const r = [...w.refs, ...(w.pages ?? []).flat()].find((m) => m.id === id)!;
      const meeting: WisprMeeting = { ...r, summary: `### Next Steps\n- item of ${id}`, notes: '', todos: id === 'todo' ? ['Book room'] : [], attendees: ['Tom Nowak'] };
      return meeting;
    },
    async participants(id) {
      w.participantCalls.push(id);
      return { people: [{ name: 'Owner', relationship: 'self' }, { name: 'Tom Nowak', relationship: 'colleague' }], selfName: 'Owner Example' };
    },
    listTools: async () => [],
  };
  return {
    now: b.clock ?? (() => NOW),
    connection: async () => w.conn,
    wispr: b.wispr ?? (async () => client),
    ledgered: async (_o, ids) => new Set(ids.filter((id) => w.saved.has(id))),
    async ledger(_o, note) {
      if (w.saved.has(note.wispr_meeting_id)) return;
      w.saved.set(note.wispr_meeting_id, note);
      w.pending.push({ id: `note-${note.wispr_meeting_id}`, origin: 'wispr', ...note });
    },
    checked: async (_o, through, ownerName) => void w.checkedCalls.push({ through, ownerName }),
    checkFailed: async () => ++w.failures,
    async claim(_o, limit, ids) {
      w.claims.push({ limit, ids });
      const taken = w.pending.filter((n) => !ids || ids.includes(n.id)).slice(0, limit);
      w.pending = w.pending.filter((n) => !taken.includes(n));
      return taken;
    },
    knownPeople: async () => ['Anna Lis'],
    timeZone: async () => 'Europe/Warsaw',
    async extract(input) {
      w.extracted.push(input);
      if (b.extract) return b.extract(input);
      return { model: 'claude-test', items: [{ title: `Do ${input.title}`, quote: 'q', owner: 'me', people: [], dueDate: null, confidence: 0.9 }] };
    },
    async importTasks(_o, noteId, items, model) {
      w.imported.push({ noteId, items, model });
      return items.length;
    },
    async fail(_o, noteId, error) {
      w.failed.push({ noteId, error });
      const n = (w.attempts.get(noteId) ?? 0) + 1;
      w.attempts.set(noteId, n);
      return n >= 3;
    },
  };
}

Deno.test('settle rule: finalized now; without the flag 20 minutes after the end; unfinalized after 12 hours', () => {
  assert.equal(isSettled(ref('a', { finalized: true, endedMinutesAgo: 1 }), NOW), true);
  assert.equal(isSettled(ref('b', { finalized: null, endedMinutesAgo: 19 }), NOW), false);
  assert.equal(isSettled(ref('c', { finalized: null, endedMinutesAgo: 21 }), NOW), true);
  assert.equal(isSettled(ref('d', { finalized: false, endedMinutesAgo: 60 }), NOW), false);
  assert.equal(isSettled(ref('e', { finalized: false, endedMinutesAgo: 12 * 60 + 1 }), NOW), true);
  assert.equal(isSettled(ref('f', { finalized: null, endedAt: null }), NOW), false);
});

Deno.test('the sweep saves settled meetings once, then extracts and imports them', async () => {
  const w = world({
    refs: [
      ref('done'),
      ref('fresh-no-flag', { finalized: null, endedMinutesAgo: 19 }),
      ref('old-no-flag', { finalized: null, endedMinutesAgo: 21 }),
      ref('writing', { finalized: false, endedMinutesAgo: 5 }),
    ],
  });
  const run = await sweepOwner(deps(w), OWNER);
  assert.deepEqual([...w.saved.keys()], ['done', 'old-no-flag']);
  assert.deepEqual(w.imported.map((i) => i.noteId), ['note-done', 'note-old-no-flag']);
  assert.deepEqual(run, { status: 'ok', detail: '2 meetings, 2 tasks' });

  // The next run sees the same meetings: nothing is fetched or saved again.
  w.gets = [];
  await sweepOwner(deps(w), OWNER);
  assert.deepEqual(w.gets, []);
  assert.equal(w.saved.size, 2);
  assert.equal(w.imported.length, 2);
});

Deno.test('a saved note holds the summary, notes with to-dos, participants and link; never emails', async () => {
  const w = world({ refs: [ref('todo')] });
  await sweepOwner(deps(w), OWNER);
  const note = w.saved.get('todo')!;
  assert.equal(note.summary, '### Next Steps\n- item of todo');
  assert.equal(note.notes, '### My to-dos\n- Book room');
  assert.deepEqual(note.attendees, [{ name: 'Owner', relationship: 'self' }, { name: 'Tom Nowak', relationship: 'colleague' }]);
  assert.equal(note.share_link, 'https://wispr.test/todo');
  assert.equal(note.shared, false);
  assert.deepEqual(w.checkedCalls.at(-1)?.ownerName, 'Owner Example');
});

Deno.test('meetings that ended before the owner connected are never read', async () => {
  const connectedAt = minutesAgo(120);
  const w = world({
    conn: { status: 'connected', connectedAt, checkedThrough: null, ownerName: null, failures: 0 },
    refs: [ref('before', { endedMinutesAgo: 121 }), ref('after', { endedMinutesAgo: 119 })],
  });
  await sweepOwner(deps(w), OWNER);
  assert.deepEqual([...w.saved.keys()], ['after']);
  assert.equal(w.searches[0].since, new Date(Date.parse(connectedAt) - 4 * 3600_000).toISOString(), 'search starts 4 h before connecting');
});

Deno.test('the next search starts 4 h before the earliest meeting still being written, else now', async () => {
  const w = world({ refs: [ref('done'), ref('writing', { finalized: false, endedMinutesAgo: 5 })] });
  await sweepOwner(deps(w), OWNER);
  assert.equal(w.checkedCalls[0].through, ref('writing', { finalized: false, endedMinutesAgo: 5 }).startedAt);

  const later = world({
    conn: { status: 'connected', connectedAt: minutesAgo(24 * 60), checkedThrough: minutesAgo(60), ownerName: null, failures: 0 },
    refs: [ref('done')],
  });
  await sweepOwner(deps(later), OWNER);
  assert.equal(later.searches[0].since, minutesAgo(60 + 240));
  assert.equal(later.checkedCalls[0].through, NOW.toISOString());
});

Deno.test('search results are followed across pages', async () => {
  const w = world({ pages: [[ref('p1')], [ref('p2')], [ref('p3')]] });
  await sweepOwner(deps(w), OWNER);
  assert.deepEqual(w.searches.map((s) => s.cursor), [undefined, '1', '2']);
  assert.deepEqual([...w.saved.keys()], ['p1', 'p2', 'p3']);
});

Deno.test('at most 5 notes are extracted a run; the rest wait for the next one', async () => {
  const w = world({ refs: Array.from({ length: 7 }, (_, i) => ref(`m${i}`)) });
  const first = await sweepOwner(deps(w), OWNER);
  assert.equal(w.saved.size, 7, 'every meeting is saved first');
  assert.deepEqual(w.claims[0], { limit: 5, ids: undefined });
  assert.equal(w.imported.length, 5);
  assert.equal(first.detail, '5 meetings, 5 tasks');
  await sweepOwner(deps(w), OWNER);
  assert.equal(w.imported.length, 7);
});

Deno.test('an expired sign-in is a failed run; pasted notes are still read', async () => {
  const w = world({
    conn: { status: 'expired', connectedAt: minutesAgo(600), checkedThrough: null, ownerName: null, failures: 0 },
    pending: [{ id: 'paste-1', origin: 'paste', shared: false, title: 'Pasted', started_at: minutesAgo(30), attendees: [], summary: 'I will call Ola', notes: '' }],
  });
  const run = await sweepOwner(deps(w, { wispr: () => Promise.reject(new Error('must not connect')) }), OWNER);
  assert.deepEqual(run, { status: 'failed', detail: 'Wispr sign-in expired; 1 meeting, 1 task' });
  assert.deepEqual(w.imported.map((i) => i.noteId), ['paste-1']);
});

Deno.test('a sign-in that expires during the run is a failed run', async () => {
  const w = world({ refs: [ref('a')] });
  const run = await sweepOwner(deps(w, { search: () => Promise.reject(new WisprAuthExpired('invalid_grant')) }), OWNER);
  assert.equal(run.status, 'failed');
  assert.match(run.detail, /^Wispr sign-in expired/);
  assert.equal(w.checkedCalls.length, 0);
});

Deno.test('one Wispr error is retried quietly; two in a row fail the run', async () => {
  const w = world({ refs: [ref('a')] });
  const broken = { search: () => Promise.reject(new ProviderError('wispr', 'MCP HTTP 503', 503)) };
  const first = await sweepOwner(deps(w, broken), OWNER);
  assert.deepEqual(first, { status: 'ok', detail: 'Wispr check failed once, retrying: MCP HTTP 503; 0 meetings, 0 tasks' });
  const second = await sweepOwner(deps(w, broken), OWNER);
  assert.equal(second.status, 'failed');
  assert.match(second.detail, /^Wispr unreachable: MCP HTTP 503/);
});

Deno.test('not connected: only pasted notes, and an ok run', async () => {
  const w = world({ conn: null });
  assert.deepEqual(await sweepOwner(deps(w), OWNER), { status: 'ok', detail: 'not connected; 0 meetings, 0 tasks' });
  assert.equal(w.searches.length, 0);
});

Deno.test('a failed read is retried; the third failure adds the fallback task and fails the run', async () => {
  const w = world({ refs: [ref('a')] });
  const broken = { extract: () => Promise.reject(new ProviderError('claude', 'Claude rate limited (HTTP 429)', 429)) };
  const first = await sweepOwner(deps(w, broken), OWNER);
  assert.deepEqual(first, { status: 'ok', detail: '0 meetings, 0 tasks; 1 to retry' });
  assert.deepEqual(w.failed, [{ noteId: 'note-a', error: 'Claude rate limited (HTTP 429)' }]);
  // The fake claim drops a failed note; the database keeps it pending for the retry.
  for (let i = 0; i < 2; i++) {
    w.pending.push({ id: 'note-a', origin: 'wispr', shared: false, title: 'Meeting a', started_at: minutesAgo(90), attendees: [], summary: 's', notes: '' });
    const run = await sweepOwner(deps(w, broken), OWNER);
    if (i === 1) assert.deepEqual(run, { status: 'failed', detail: "Couldn't read action items from Meeting a: added a task to go through them; 0 meetings, 0 tasks" });
  }
});

Deno.test('extraction gets the meeting day in the owner\'s time zone, known people and the owner\'s name', async () => {
  const w = world({ refs: [ref('late', { startedAt: '2026-12-19T23:30:00Z', endedAt: '2026-12-19T23:50:00Z' })] });
  await sweepOwner(deps(w), OWNER);
  const input = w.extracted[0];
  assert.equal(input.meetingDate, '2026-12-20', 'late evening UTC is the next day in Warsaw');
  assert.deepEqual(input.knownPeople, ['Anna Lis', 'Tom Nowak']);
  assert.equal(input.ownerName, 'Owner Example');
  assert.equal(dayIn('2026-12-19T23:30:00Z', 'Not/AZone'), '2026-12-20');
});

Deno.test('a shared meeting is saved as shared, without asking Wispr for its participants', async () => {
  const w = world({ refs: [ref('theirs', { shared: true })] });
  await sweepOwner(deps(w), OWNER);
  assert.deepEqual(w.participantCalls, []);
  assert.equal(w.saved.get('theirs')?.shared, true);
  assert.deepEqual(w.saved.get('theirs')?.attendees, [{ name: 'Tom Nowak', relationship: 'unknown' }]);
  assert.equal(w.extracted[0].shared, true);
});

Deno.test('items go to the import with the person for "other" and the candidate for "unclear"', async () => {
  const w = world({
    pending: [{ id: 'n1', origin: 'paste', shared: false, title: 'Sync', started_at: minutesAgo(30), attendees: null, summary: 's', notes: '' }],
  });
  const result = await processNotes(
    deps(w, {
      extract: async () => ({
        model: 'claude-test',
        items: [
          { title: 'Mine', quote: 'I will', owner: 'me', people: [], dueDate: '2026-12-21', confidence: 0.9 },
          { title: 'Tom\'s', quote: 'Tom will', owner: 'other', people: ['Tom Nowak'], dueDate: null, confidence: 0.8 },
          { title: 'Ours', quote: 'Anna or Tom', owner: 'unclear', people: ['Anna', 'Tom'], dueDate: null, confidence: 0.6 },
        ],
      }),
    }),
    OWNER,
    { limit: 1, ids: ['n1'], ownerName: null, startedAt: NOW.getTime() },
  );
  assert.deepEqual(result, { notes: 1, tasks: 3, fallbacks: [], failed: 0 });
  assert.deepEqual(w.claims, [{ limit: 1, ids: ['n1'] }]);
  assert.deepEqual(w.imported[0].items.map((i) => [i.owner, i.person, i.due_date]), [
    ['me', null, '2026-12-21'],
    ['other', 'Tom Nowak', null],
    ['unclear', 'Anna', null],
  ]);
});

Deno.test('a run out of time leaves the remaining notes for the next run', async () => {
  let t = NOW.getTime();
  const w = world({ refs: [ref('a'), ref('b')] });
  // Every clock read moves 40 s: the budget runs out before the second extraction.
  await sweepOwner(deps(w, { clock: () => new Date((t += 40_000)) }), OWNER);
  assert.ok(w.imported.length < 2);
});

Deno.test('text is cut to whole characters within the byte limit', () => {
  assert.equal(fitBytes('abc', 10), 'abc');
  assert.equal(fitBytes('ąąą', 4), 'ąą');
  assert.equal(new TextEncoder().encode(fitBytes('ż'.repeat(80_000), 100_000)).length, 100_000);
});

Deno.test('a meeting Wispr fails to return is held for an hour after it ended; the others are still saved (review F4)', async () => {
  const w = world({ refs: [ref('bad', { endedMinutesAgo: 30 }), ref('a')] });
  const run = await sweepOwner(deps(w, { unfetchable: ['bad'] }), OWNER);
  assert.deepEqual([...w.saved.keys()], ['a']);
  assert.equal(run.status, 'ok');
  assert.equal(w.checkedCalls.at(-1)?.through, ref('bad', { endedMinutesAgo: 30 }).startedAt, 'the next search still reaches it');
});

Deno.test('given up an hour after it ended, the meeting is saved without text and its read fails (review F4, F8)', async () => {
  const w = world({ refs: [ref('bad', { endedMinutesAgo: 61 }), ref('a')] });
  await sweepOwner(deps(w, { unfetchable: ['bad'] }), OWNER);
  const note = w.saved.get('bad')!;
  assert.deepEqual([note.title, note.summary, note.notes], ['Meeting bad', '', '']);
  assert.deepEqual(w.extracted.map((e) => e.title), ['Meeting a'], 'no AI call for a note without text');
  assert.deepEqual(w.failed, [{ noteId: 'note-bad', error: 'No meeting text from Wispr' }]);
});

Deno.test('when no meeting comes back at all, it is a Wispr error, and nothing is given up (review F4)', async () => {
  const w = world({ refs: [ref('bad', { endedMinutesAgo: 600 })] });
  const run = await sweepOwner(deps(w, { unfetchable: ['bad'] }), OWNER);
  assert.equal(w.saved.size, 0);
  assert.equal(w.failures, 1);
  assert.match(run.detail, /Wispr check failed once/);
});

Deno.test('a meeting with no end time and no flag is read 12 h after it started, not held forever (review F6)', async () => {
  const w = world({
    refs: [
      ref('open', { endedAt: null, finalized: null, startedAt: minutesAgo(11 * 60) }),
      ref('stale', { endedAt: null, finalized: null, startedAt: minutesAgo(12 * 60 + 1) }),
    ],
  });
  await sweepOwner(deps(w), OWNER);
  assert.deepEqual([...w.saved.keys()], ['stale']);
  assert.equal(w.checkedCalls.at(-1)?.through, minutesAgo(11 * 60));
});
