import assert from 'node:assert/strict';

import { ProviderError } from '../_shared/jev.ts';
import {
  band,
  bandsFrom,
  decide,
  type Decision,
  DEFAULT_BAND,
  isTitleFix,
  mergeAtFrom,
  mayHint,
  type SortDeps,
  sortOwnerTasks,
  sweepRun,
  type TaskRow,
  titleUntouched,
} from './sort.ts';

const CAPTURED = '2026-12-15T08:00:00.000Z';
const bands = bandsFrom([]);

function task(over: Partial<TaskRow> = {}): TaskRow {
  return {
    id: 'task-1',
    title: 'call bob re invoce',
    raw_input: 'call bob re invoce',
    due_date: null,
    list_id: null,
    tag_ids: [],
    important: null,
    urgent: null,
    keywords: [],
    field_source: { title: 'owner', raw_input: 'owner', captured_at: 'owner' },
    field_edited_at: { title: CAPTURED, raw_input: CAPTURED, captured_at: CAPTURED },
    ...over,
  };
}

const jev = (over: object = {}) => ({ model: 'jev-1.14.0', ...over });

Deno.test('bands: at auto_at applies, at suggest_at suggests, below is ignored', () => {
  assert.equal(band(0.9, DEFAULT_BAND), 'applied');
  assert.equal(band(0.899, DEFAULT_BAND), 'suggested');
  assert.equal(band(0.67, DEFAULT_BAND), 'suggested');
  assert.equal(band(0.669, DEFAULT_BAND), null);
  const custom = bandsFrom([{ field_group: 'list', auto_at: '0.95', suggest_at: '0.5' }]);
  assert.deepEqual(custom.list, { autoAt: 0.95, suggestAt: 0.5 });
  assert.deepEqual(custom.urgent, DEFAULT_BAND);
});

Deno.test('list, important and urgent follow their bands', () => {
  const decisions = decide(
    task(),
    jev({
      list: { value: 'L-work', confidence: 0.95 },
      important: { value: true, confidence: 0.7 },
      urgent: { value: true, confidence: 0.5 },
    }),
    null,
    bands,
  );
  assert.deepEqual(decisions, [
    { field: 'list_id', kind: 'applied', value: 'L-work', confidence: 0.95, model: 'jev-1.14.0' },
    { field: 'important', kind: 'suggested', value: true, confidence: 0.7, model: 'jev-1.14.0' },
  ]);
});

Deno.test('a confident "no" for important or urgent is never written (review F1)', () => {
  const decisions = decide(
    task({ due_date: '2027-01-15' }),
    jev({ important: { value: false, confidence: 0.99 }, urgent: { value: false, confidence: 0.99 } }),
    null,
    bands,
  );
  assert.deepEqual(decisions, []);
});

Deno.test('fields the owner set, or values already in place, produce nothing', () => {
  const owned = task({
    list_id: 'L-home',
    important: false,
    field_source: { title: 'owner', captured_at: 'owner', list_id: 'owner', important: 'owner' },
  });
  assert.deepEqual(
    decide(owned, jev({ list: { value: 'L-work', confidence: 0.99 }, important: { value: true, confidence: 0.99 } }), null, bands),
    [],
  );
  // Inbox (null) when the task is already in Inbox: no change.
  assert.deepEqual(decide(task(), jev({ list: { value: null, confidence: 0.99 } }), null, bands), []);
});

Deno.test('tags: sure ones are added, likely ones suggested on top, existing ones kept', () => {
  const decisions = decide(
    task({ tag_ids: ['T-old'] }),
    jev({
      tags: [
        { id: 'T-old', probability: 0.99 },
        { id: 'T-client', probability: 0.96 },
        { id: 'T-phone', probability: 0.92 },
        { id: 'T-money', probability: 0.7 },
        { id: 'T-home', probability: 0.1 },
      ],
    }),
    null,
    bands,
  );
  assert.deepEqual(decisions, [
    { field: 'tag_ids', kind: 'applied', value: ['T-old', 'T-client', 'T-phone'], confidence: 0.92, model: 'jev-1.14.0' },
    { field: 'tag_ids', kind: 'suggested', value: ['T-old', 'T-client', 'T-phone', 'T-money'], confidence: 0.7, model: 'jev-1.14.0' },
  ]);
  const owned = task({ field_source: { title: 'owner', captured_at: 'owner', tag_ids: 'owner' } });
  assert.deepEqual(decide(owned, jev({ tags: [{ id: 'T-client', probability: 0.99 }] }), null, bands), []);
});

Deno.test('title: fixed only while exactly as captured, and only as a correction', () => {
  const tidy = { model: 'claude-haiku-5-5', title: 'Call Bob re invoice', keywords: [], research: null };
  assert.deepEqual(decide(task(), null, tidy, bands), [
    { field: 'title', kind: 'applied', value: 'Call Bob re invoice', confidence: null, model: 'claude-haiku-5-5' },
  ]);
  const edited = task({ field_edited_at: { title: '2026-12-15T09:00:00.000Z', captured_at: CAPTURED } });
  assert.equal(titleUntouched(edited), false);
  assert.deepEqual(decide(edited, null, tidy, bands), []);
  // Same instant written differently still counts as untouched.
  assert.equal(titleUntouched(task({ field_edited_at: { title: '2026-12-15T08:00:00+00:00', captured_at: CAPTURED } })), true);
  assert.equal(isTitleFix('call bob', 'Call Bob'), true);
  assert.equal(isTitleFix('call bob', 'call bob'), false);
  assert.equal(isTitleFix('call bob', ''), false);
  assert.equal(isTitleFix('call bob', 'Telephone Robert about the overdue invoice from last month'), false);
});

Deno.test('keywords: cleaned, at most five, skipped when unchanged', () => {
  const tidy = { model: 'claude-haiku-5-5', title: null, research: null, keywords: [' Invoice', 'bob', 'invoice', '', 'call', 'money', 'billing', 'extra'] };
  assert.deepEqual(decide(task(), null, tidy, bands), [
    { field: 'keywords', kind: 'applied', value: ['Invoice', 'bob', 'call', 'money', 'billing'], confidence: null, model: 'claude-haiku-5-5' },
  ]);
  assert.deepEqual(decide(task({ keywords: ['bob', 'INVOICE'] }), null, { ...tidy, keywords: ['invoice', 'Bob'] }, bands), []);
});

Deno.test('research hint: only on an open task with none, not dismissed or cleared by the owner (S-28)', () => {
  const tidy = { model: 'claude-haiku-5-5', title: null, keywords: [], research: 'nearby' as const };
  const hint = { field: 'research_hint', kind: 'applied', value: 'nearby', confidence: null, model: 'claude-haiku-5-5' };
  assert.deepEqual(decide(task(), null, tidy, bands), [hint]);
  assert.deepEqual(decide(task(), null, { ...tidy, research: null }, bands), []);
  assert.deepEqual(decide(task({ research_hint: 'topic' }), null, tidy, bands), []);
  assert.deepEqual(decide(task({ research_dismissed_at: CAPTURED }), null, tidy, bands), []);
  assert.deepEqual(decide(task({ completed_at: CAPTURED }), null, tidy, bands), []);
  const undone = task({ field_source: { ...task().field_source, research_hint: 'owner' } });
  assert.equal(mayHint(undone), false);
  assert.deepEqual(decide(undone, null, tidy, bands), []);
});

type Call = [string, ...unknown[]];

function fakeDeps(tasks: TaskRow[], over: Partial<SortDeps> = {}): { deps: SortDeps; calls: Call[] } {
  const calls: Call[] = [];
  const deps: SortDeps = {
    claim: async (owner, ids, force, limit) => {
      calls.push(['claim', owner, ids, force, limit]);
      return tasks;
    },
    context: async () => ({ lists: [{ id: 'L-work', name: 'Work' }], tags: [], bands }),
    jev: async () => ({ model: 'jev-1.14.0', answers: { list: { type: 'choice', choice: 'list_0', confidence: 0.97 } } }),
    tidy: async () => ({ model: 'claude-haiku-5-5', title: null, keywords: ['invoice'], research: null }),
    apply: async (owner, taskId, decisions: Decision[]) => {
      calls.push(['apply', taskId, decisions.map((d) => `${d.field}:${d.kind}`)]);
    },
    finish: async (owner, taskId, ok) => {
      calls.push(['finish', taskId, ok]);
    },
    release: async (owner, taskIds) => {
      calls.push(['release', taskIds]);
    },
    today: () => '2026-12-15',
    newId: () => 'batch-1',
    ...over,
  };
  return { deps, calls };
}

Deno.test('sorts claimed tasks and marks them sorted', async () => {
  const { deps, calls } = fakeDeps([task()]);
  const report = await sortOwnerTasks(deps, 'owner-1', { ids: ['task-1'], limit: 1 });
  assert.deepEqual(report, { claimed: 1, sorted: 1, failed: 0, released: 0, errors: [] });
  assert.deepEqual(calls, [
    ['claim', 'owner-1', ['task-1'], false, 1],
    ['apply', 'task-1', ['list_id:applied', 'keywords:applied']],
    ['finish', 'task-1', true],
  ]);
});

Deno.test('a provider failure writes nothing and leaves the task for the sweep to retry', async () => {
  const { deps, calls } = fakeDeps([task(), task({ id: 'task-2', title: 'buy milk', raw_input: 'buy milk' })], {
    jev: async (body) => {
      if (String(body.state).includes('milk')) throw new ProviderError('jev', 'Jev key rejected (HTTP 401)', 401);
      return { answers: {} };
    },
  });
  const report = await sortOwnerTasks(deps, 'owner-1');
  assert.deepEqual(report, { claimed: 2, sorted: 1, failed: 1, released: 0, errors: ['Jev key rejected (HTTP 401)'] });
  assert.deepEqual(calls.filter((c) => c[1] === 'task-2'), [['finish', 'task-2', false]]);
  assert.deepEqual(sweepRun(report), { status: 'failed', detail: 'Sorted 1 of 2 tasks; 1 failed: Jev key rejected (HTTP 401)' });
});

Deno.test('nothing to sort is a successful, quiet run', async () => {
  const { deps, calls } = fakeDeps([]);
  const report = await sortOwnerTasks(deps, 'owner-1');
  assert.deepEqual(report, { claimed: 0, sorted: 0, failed: 0, released: 0, errors: [] });
  assert.equal(calls.length, 1);
  assert.deepEqual(sweepRun(report), { status: 'ok', detail: 'Sorted 0 of 0 tasks' });
});

Deno.test('when the owner set every field Jev could answer, only Claude is asked', async () => {
  let jevCalls = 0;
  const owned = task({
    list_id: 'L-work',
    important: true,
    urgent: false,
    tag_ids: ['T-a'],
    field_source: { title: 'owner', captured_at: 'owner', list_id: 'owner', tag_ids: 'owner', important: 'owner', urgent: 'owner' },
  });
  const { deps, calls } = fakeDeps([owned], {
    jev: async () => {
      jevCalls++;
      return { answers: {} };
    },
  });
  await sortOwnerTasks(deps, 'owner-1');
  assert.equal(jevCalls, 0);
  assert.deepEqual(calls.at(-2), ['apply', 'task-1', ['keywords:applied']]);
});

Deno.test('Claude is still asked when only a research hint is open', async () => {
  let tidyCalls = 0;
  const owned = task({
    title: 'mine',
    keywords: ['x'],
    field_source: { title: 'owner', captured_at: 'owner', keywords: 'owner' },
    field_edited_at: { title: '2026-12-15T09:00:00.000Z', captured_at: CAPTURED, keywords: CAPTURED },
  });
  const { deps } = fakeDeps([owned], {
    tidy: async () => {
      tidyCalls++;
      return { model: 'claude-haiku-5-5', title: null, keywords: [], research: null };
    },
  });
  await sortOwnerTasks(deps, 'owner-1');
  assert.equal(tidyCalls, 1);
  await sortOwnerTasks({ ...deps, claim: async () => [{ ...owned, research_dismissed_at: CAPTURED }] }, 'owner-1');
  assert.equal(tidyCalls, 1);
});

Deno.test('a provider that throws at once (missing key) fails the task cleanly', async () => {
  const { deps, calls } = fakeDeps([task()], {
    jev: () => Promise.reject(new ProviderError('jev', 'TYPESAFE_API_KEY is not set')),
    tidy: () => {
      throw new ProviderError('claude', 'ANTHROPIC_API_KEY is not set');
    },
  });
  const report = await sortOwnerTasks(deps, 'owner-1');
  assert.equal(report.failed, 1);
  assert.deepEqual(calls.at(-1), ['finish', 'task-1', false]);
});

Deno.test('past the run deadline, unstarted tasks are handed back, not held (review F4)', async () => {
  let clock = 0;
  const tasks = ['a', 'b', 'c'].map((id) => task({ id }));
  const { deps, calls } = fakeDeps(tasks, {
    now: () => clock,
    tidy: async () => {
      clock += 60_000; // each task takes a minute
      return { model: 'claude-haiku-5-5', title: null, keywords: ['x'], research: null };
    },
  });
  const report = await sortOwnerTasks(deps, 'owner-1', { concurrency: 1, deadlineMs: 100_000 });
  assert.equal(report.sorted, 2);
  assert.equal(report.released, 1);
  assert.deepEqual(calls.at(-1), ['release', ['c']]);
});

Deno.test('tasks waiting after failed attempts make the sweep fail visibly (review F5)', () => {
  const report = { claimed: 0, sorted: 0, failed: 0, released: 0, errors: [] };
  assert.deepEqual(sweepRun(report, 2), {
    status: 'failed',
    detail: 'Sorted 0 of 0 tasks; 2 tasks waiting after failed attempts (retried daily)',
  });
  assert.deepEqual(sweepRun(report, 0), { status: 'ok', detail: 'Sorted 0 of 0 tasks' });
});

// --- S-16: duplicates -------------------------------------------------------------------------

const shortlist = [
  { id: 'task-old', title: 'Call Anna re the offer', notes_head: null, due_date: null },
  { id: 'task-q1', title: 'Send Q1 report to Anna', notes_head: null, due_date: null },
];

function duplicateDeps(over: Partial<SortDeps> = {}, tasks: TaskRow[] = [task({ id: 'task-new', title: 'call Anna about the offer' })]) {
  const warnings: string[] = [];
  const made = fakeDeps(tasks, {
    candidates: async (owner, taskId) => {
      made.calls.push(['candidates', taskId]);
      return shortlist;
    },
    matchDuplicate: async (input) => {
      made.calls.push(['match', input.task.title, input.candidates.map((c) => c.id)]);
      return { into: 'task-old', confidence: 0.92, model: 'claude-haiku-5-5' };
    },
    suggestMerge: async (owner, taskId, into, confidence) => {
      made.calls.push(['suggestMerge', taskId, into, confidence]);
    },
    warn: (message) => warnings.push(message),
    ...over,
  });
  return { ...made, warnings };
}

Deno.test('duplicates: a confident match on a first sort is suggested, after the sort writes', async () => {
  const { deps, calls } = duplicateDeps();
  const report = await sortOwnerTasks(deps, 'owner-1');
  assert.equal(report.sorted, 1);
  assert.deepEqual(calls.slice(1), [
    ['candidates', 'task-new'],
    ['match', 'call Anna about the offer', ['task-old', 'task-q1']],
    ['apply', 'task-new', ['list_id:applied', 'keywords:applied']],
    ['suggestMerge', 'task-new', 'task-old', 0.92],
    ['finish', 'task-new', true],
  ]);
});

Deno.test('duplicates: below the merge bar, or no match, nothing is suggested', async () => {
  for (const [result, mergeAt] of [
    [{ into: 'task-old', confidence: 0.79, model: 'm' }, undefined],
    [{ into: 'task-old', confidence: 0.85, model: 'm' }, 0.86],
    [{ into: null, confidence: 0, model: 'm' }, undefined],
  ] as const) {
    const { deps, calls } = duplicateDeps({
      matchDuplicate: async () => result,
      context: async () => ({ lists: [], tags: [], bands, mergeAt }),
    });
    await sortOwnerTasks(deps, 'owner-1');
    assert.equal(calls.some((c) => c[0] === 'suggestMerge'), false, JSON.stringify(result));
  }
});

Deno.test('duplicates: a match outside the shortlist, or the task itself, is ignored', async () => {
  for (const into of ['task-elsewhere', 'task-new']) {
    const { deps, calls } = duplicateDeps({ matchDuplicate: async () => ({ into, confidence: 0.99, model: 'm' }) });
    await sortOwnerTasks(deps, 'owner-1');
    assert.equal(calls.some((c) => c[0] === 'suggestMerge'), false, into);
  }
});

Deno.test('duplicates: an empty shortlist never asks Claude', async () => {
  const { deps, calls } = duplicateDeps({ candidates: async () => [] });
  await sortOwnerTasks(deps, 'owner-1');
  assert.equal(calls.some((c) => c[0] === 'match'), false);
});

Deno.test('duplicates: re-sorts, subtasks, repeat copies and done tasks are not checked', async () => {
  const cases: [Partial<TaskRow>, boolean][] = [
    [{ ai_sorted_at: CAPTURED }, false],
    [{ parent_id: 'task-parent' }, false],
    [{ repeat_of: 'task-series' }, false],
    [{ completed_at: CAPTURED }, false],
  ];
  for (const [over] of cases) {
    const { deps, calls } = duplicateDeps({}, [task({ id: 'task-new', ...over })]);
    await sortOwnerTasks(deps, 'owner-1');
    assert.equal(calls.some((c) => c[0] === 'candidates'), false, JSON.stringify(over));
  }
  const { deps, calls } = duplicateDeps();
  await sortOwnerTasks(deps, 'owner-1', { force: true });
  assert.equal(calls.some((c) => c[0] === 'candidates'), false, 'force');
});

Deno.test('duplicates: a failing check or suggestion never fails the sort', async () => {
  for (const over of [
    { candidates: async () => { throw new Error('rpc down'); } },
    { matchDuplicate: async () => { throw new ProviderError('claude', 'Claude rate limited (HTTP 429)', 429); } },
    { suggestMerge: async () => { throw new Error('suggest merge: task is not open'); } },
  ] as Partial<SortDeps>[]) {
    const { deps, calls, warnings } = duplicateDeps(over);
    const report = await sortOwnerTasks(deps, 'owner-1');
    assert.deepEqual([report.sorted, report.failed], [1, 0]);
    assert.deepEqual(calls.at(-1), ['finish', 'task-new', true]);
    assert.equal(warnings.length, 1);
  }
});

Deno.test('duplicates: the merge bar comes from the merge group, 0.80 by default', () => {
  assert.equal(mergeAtFrom([]), 0.8);
  assert.equal(mergeAtFrom([{ field_group: 'list', suggest_at: '0.5' }, { field_group: 'merge', suggest_at: '0.83' }]), 0.83);
});
