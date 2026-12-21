import assert from 'node:assert/strict';
import Anthropic from 'npm:@anthropic-ai/sdk@1.20.0';

import { ProviderError } from '../_shared/jev.ts';
import { cleanText, isQuietWeek, MAX_TEXT, QUIET_WEEK, retry, type ReviewRow, sweep, type SummaryDeps, weekLabel } from './write.ts';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const FIGURES = {
  week_start: '2027-01-04',
  completed: 23,
  postpones: { count: 6, days: 9 },
  wins: [{ title: 'Quote for Anna', quadrant: 1 }],
  slipped: [{ title: 'Tax return', count: 3, days: 5 }],
};

const row = (more: Partial<ReviewRow> = {}): ReviewRow => ({
  id: 'r1',
  owner_id: OWNER,
  week_start: '2027-01-04',
  figures: FIGURES,
  summary_status: 'pending',
  summary_attempts: 0,
  ...more,
});

/** An in-memory weekly_reviews table and a Claude that answers with `reply`. */
function fake(rows: ReviewRow[], reply: () => unknown) {
  const table = new Map(rows.map((r) => [r.id, { ...r }]));
  const calls: { params: { model: string; messages: { content: string }[] }; options: unknown }[] = [];
  const runs: string[] = [];
  const client = {
    messages: {
      parse: async (params: (typeof calls)[number]['params'], options: unknown) => {
        calls.push({ params, options });
        return reply();
      },
    },
  } as unknown as Anthropic;
  const deps: SummaryDeps = {
    client: () => client,
    pending: () => Promise.resolve([...table.values()].filter((r) => r.summary_status === 'pending' && r.summary_attempts < 3).map((r) => ({ ...r }))),
    row: (owner, week) => Promise.resolve([...table.values()].find((r) => r.owner_id === owner && r.week_start === week) ?? null),
    claimAttempt: (id, owner, from, to) => {
      const r = table.get(id);
      if (!r || r.owner_id !== owner || r.summary_attempts !== from) return Promise.resolve(false);
      r.summary_attempts = to;
      return Promise.resolve(true);
    },
    save: (id, owner, fields, attempt) => {
      const r = table.get(id);
      if (r && r.owner_id === owner && r.summary_status !== 'ok' && (attempt === undefined || r.summary_attempts === attempt)) Object.assign(r, fields);
      return Promise.resolve();
    },
    logRun: (owner, status, detail) => Promise.resolve(void runs.push(`${owner} ${status} ${detail}`)),
  };
  return { deps, table, calls, runs };
}

const answer = (summary: string) => () => ({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', parsed_output: { summary } });
const failing = () => {
  throw new ProviderError('claude', 'Claude request failed (HTTP 529)', 529);
};

Deno.test('sweep: writes the text from the stored figures and marks it ok', async () => {
  const { deps, table, calls } = fake([row()], answer('You finished 23 tasks, including Quote for Anna. Tax return slipped 3 times.'));
  assert.deepEqual(await sweep(deps), { ok: 1, pending: 0, failed: 0, skipped: 0 });
  const r = table.get('r1')!;
  assert.equal(r.summary_status, 'ok');
  assert.equal(r.summary_text, 'You finished 23 tasks, including Quote for Anna. Tax return slipped 3 times.');
  assert.equal((r as ReviewRow & { summary_model?: string }).summary_model, 'claude-haiku-5-5');
  assert.equal(r.summary_attempts, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].params.messages[0].content), FIGURES, 'only the figures are sent');
});

Deno.test('sweep: a provider failure leaves the week pending until the last attempt, then failed with a run', async () => {
  const { deps, table, runs } = fake([row()], failing);
  assert.deepEqual(await sweep(deps), { ok: 0, pending: 1, failed: 0, skipped: 0 });
  assert.equal(table.get('r1')!.summary_status, 'pending');
  await sweep(deps);
  assert.deepEqual(await sweep(deps), { ok: 0, pending: 0, failed: 1, skipped: 0 });
  assert.equal(table.get('r1')!.summary_status, 'failed');
  assert.equal(table.get('r1')!.summary_attempts, 3);
  assert.deepEqual(runs, [`${OWNER} failed Summary text not written for week of 4 Jan 2027 (claude: Claude request failed (HTTP 529))`]);
  assert.deepEqual(await sweep(deps), { ok: 0, pending: 0, failed: 0, skipped: 0 }, 'no attempts left: not tried again');
});

Deno.test('sweep: an empty or refused answer counts as a failure', async () => {
  const empty = fake([row()], answer('   '));
  assert.equal((await sweep(empty.deps)).pending, 1);
  const refused = fake([row()], () => ({ model: 'm', stop_reason: 'refusal', parsed_output: null }));
  assert.equal((await sweep(refused.deps)).pending, 1);
});

Deno.test('sweep: a quiet week gets a fixed line without calling the AI', async () => {
  const { deps, table, calls } = fake([row({ figures: { week_start: '2027-01-04', completed: 0, postpones: { count: 0 } } })], failing);
  assert.deepEqual(await sweep(deps), { ok: 1, pending: 0, failed: 0, skipped: 0 });
  assert.equal(table.get('r1')!.summary_text, QUIET_WEEK);
  assert.equal(calls.length, 0);
});

Deno.test('sweep: an attempt another run took is skipped (no double write)', async () => {
  const { deps, calls } = fake([row()], answer('x'));
  const stale = { ...deps, pending: async () => [row({ summary_attempts: 0 })] };
  await deps.claimAttempt('r1', OWNER, 0, 1); // another run got there first
  assert.deepEqual(await sweep(stale), { ok: 0, pending: 0, failed: 0, skipped: 1 });
  assert.equal(calls.length, 0);
});

Deno.test('retry: rewrites a failed week for its owner; refuses other owners, written and unknown weeks', async () => {
  const { deps, table } = fake(
    [row({ summary_status: 'failed', summary_attempts: 3 }), row({ id: 'r2', week_start: '2027-01-11', summary_status: 'ok', summary_text: 'done' })],
    answer('You finished 23 tasks.'),
  );
  assert.deepEqual(await retry(deps, OWNER, { week_start: '2027-01-04' }), { status: 200, body: { status: 'ok', summary_text: 'You finished 23 tasks.' } });
  assert.equal(table.get('r1')!.summary_attempts, 4, 'a retry claims one more attempt, past the job\'s cap');
  assert.equal((await retry(deps, OTHER, { week_start: '2027-01-04' })).status, 404, "another owner's week is not found");
  assert.equal((await retry(deps, OWNER, { week_start: '2027-01-11' })).status, 409);
  assert.equal((await retry(deps, OWNER, { week_start: '2026-12-28' })).status, 404);
  assert.equal((await retry(deps, OWNER, { week_start: 'monday' })).status, 400);
  assert.equal((await retry(deps, OWNER, null)).status, 400);
});

Deno.test('retry: a failure leaves it pending while the job has attempts left, else failed; answered 503', async () => {
  const pending = fake([row({ summary_attempts: 1 })], failing);
  assert.deepEqual(await retry(pending.deps, OWNER, { week_start: '2027-01-04' }), { status: 503, body: { status: 'pending', summary_text: null } });
  assert.equal(pending.table.get('r1')!.summary_attempts, 2);
  const failed = fake([row({ summary_status: 'failed', summary_attempts: 3 })], failing);
  assert.deepEqual(await retry(failed.deps, OWNER, { week_start: '2027-01-04' }), { status: 503, body: { status: 'failed', summary_text: null } });
});

Deno.test('a retry and a sweep never hold one attempt; a late failure never wipes written text', async () => {
  // Both read the row at attempt 1. The retry claims 1 → 2 and writes; the sweep's claim then fails.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let call = 0;
  const { deps, table } = fake([row({ summary_attempts: 1 })], async () => {
    call++;
    if (call === 1) {
      await gate;
      throw new ProviderError('claude', 'timeout', 504);
    }
    return answer('Written by the retry.')();
  });
  const stale = { ...deps, pending: async () => [row({ summary_attempts: 1 })] };
  const first = sweep(stale); // claims 1 → 2, then waits inside Claude
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((await retry(deps, OWNER, { week_start: '2027-01-04' })).status, 200, 'the retry claims 2 → 3 and writes');
  release();
  assert.deepEqual(await first, { ok: 0, pending: 1, failed: 0, skipped: 0 });
  assert.equal(table.get('r1')!.summary_status, 'ok', "the sweep's late failure is not saved over the text");
  assert.equal(table.get('r1')!.summary_text, 'Written by the retry.');
});

Deno.test('writes name the owner: another owner\'s row is never claimed', async () => {
  const { deps } = fake([row()], answer('x'));
  assert.equal(await deps.claimAttempt('r1', OTHER, 0, 1), false);
});

Deno.test('cleanText: whitespace collapsed, capped, empty is none', () => {
  assert.equal(cleanText('  a \n b  '), 'a b');
  assert.equal(cleanText(' \n '), null);
  const long = cleanText('x'.repeat(MAX_TEXT + 50))!;
  assert.equal(long.length, MAX_TEXT);
  assert.ok(long.endsWith('…'));
});

Deno.test('isQuietWeek and weekLabel', () => {
  assert.equal(isQuietWeek({ completed: 0, postpones: { count: 0 } }), true);
  assert.equal(isQuietWeek({ completed: 0, postpones: { count: 1 } }), false);
  assert.equal(isQuietWeek({ completed: 2 }), false);
  assert.equal(isQuietWeek(null), true);
  assert.equal(weekLabel('2027-01-04'), '4 Jan 2027');
});
