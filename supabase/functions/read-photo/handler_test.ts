import assert from 'node:assert/strict';

import { ProviderError } from '../_shared/jev.ts';
import { cronCaller, FAILURES, handleReading, type HandleDeps, type JobRun, ownerNote, processReading, type ReadingContext, type ReadingRow, sweep } from './handler.ts';
import { NOTHING_TO_READ, TOO_LARGE, UnreadableError } from './read.ts';

const OWNER = '14300000-0000-4000-8000-000000000001';
const OTHER = '14300000-0000-4000-8000-000000000002';
const ATTACHMENT = 'a1430000-0000-4000-8000-000000000001';
const ROW: ReadingRow = { id: 'r1', owner_id: OWNER, task_id: 't1', attachment_id: ATTACHMENT, mode: 'new', attempt: 1 };
const CTX: ReadingContext = {
  task: { title: 'boiler service', rawInput: 'boiler service', subtasks: ['Pay the invoice'] },
  photo: { filePath: `${OWNER}/p1`, mimeType: 'image/jpeg', sizeBytes: 300_000 },
  today: '2027-01-18',
};

function fakeDeps(over: Partial<HandleDeps> = {}, claimed: ReadingRow[] = [ROW]) {
  const calls = { apply: [] as unknown[][], finish: [] as unknown[][], sort: [] as unknown[][], read: [] as unknown[], runs: [] as JobRun[], order: [] as string[] };
  const deps: HandleDeps = {
    findByAttachment: async (id) => (id === ATTACHMENT ? { id: 'r1', owner_id: OWNER } : null),
    claim: async () => claimed,
    load: async () => CTX,
    download: async () => btoa('jpeg'),
    read: async (input) => {
      calls.read.push(input);
      return { reading: { title: 'Service the boiler', items: [], confident: true }, model: 'claude-haiku-test' };
    },
    apply: async (...args) => {
      calls.order.push('apply');
      calls.apply.push(args);
      return {};
    },
    finish: async (...args) => {
      calls.order.push('finish');
      calls.finish.push(args);
      return true;
    },
    sort: async (...args) => {
      calls.order.push('sort');
      calls.sort.push(args);
    },
    owners: async () => [OWNER],
    logRun: async (row) => {
      calls.runs.push(row);
    },
    now: () => new Date('2027-01-18T10:00:00Z'),
    ...over,
  };
  return { deps, calls };
}

Deno.test('a reading is applied, finished done, then its task is sorted', async () => {
  const { deps, calls } = fakeDeps();
  const outcome = await processReading(deps, ROW);
  assert.deepEqual(outcome, { status: 'done', model: 'claude-haiku-test' });
  assert.deepEqual(calls.order, ['apply', 'finish', 'sort']);
  assert.deepEqual(calls.apply[0], ['r1', { title: 'Service the boiler', items: [], confident: true, model: 'claude-haiku-test' }]);
  assert.deepEqual(calls.finish[0], ['r1', 'done', null, 'claude-haiku-test']);
  assert.deepEqual(calls.sort[0], [OWNER, 't1']);
});

Deno.test('the note is the capture text for a new photo, the title for an added one', async () => {
  const { deps, calls } = fakeDeps({ load: async () => ({ ...CTX, task: { title: 'Fix the bike', rawInput: 'fix bike ~home', subtasks: [] } }) });
  await processReading(deps, ROW);
  await processReading(deps, { ...ROW, mode: 'add' });
  assert.equal((calls.read[0] as { note: string }).note, 'fix bike ~home');
  assert.equal((calls.read[1] as { note: string; mode: string }).note, 'Fix the bike');
  assert.equal((calls.read[1] as { mode: string }).mode, 'add');
});

Deno.test('a new photo captured without a note sends no note, not the stand-in title', async () => {
  const { deps, calls } = fakeDeps({ load: async () => ({ ...CTX, task: { title: 'Photo from 23 Dec', rawInput: 'Photo from 23 Dec', subtasks: [] } }) });
  await processReading(deps, ROW);
  assert.equal((calls.read[0] as { note: string }).note, '');
  assert.equal(ownerNote('Photo from 5 Sept'), '');
  assert.equal(ownerNote('Photo from the dentist'), 'Photo from the dentist');
});

Deno.test('a provider failure with an attempt left gives the reading back for the sweep', async () => {
  const { deps, calls } = fakeDeps({ read: () => Promise.reject(new ProviderError('claude', 'Claude request timed out')) });
  const outcome = await processReading(deps, ROW);
  assert.deepEqual(outcome, { status: 'queued', error: FAILURES.provider, provider: true });
  assert.deepEqual(calls.finish[0], ['r1', 'queued', FAILURES.provider, null]);
  assert.equal(calls.apply.length, 0);
  assert.equal(calls.sort.length, 0);
});

Deno.test('a failure on the last attempt fails the reading', async () => {
  const { deps, calls } = fakeDeps({ apply: () => Promise.reject(new Error('apply reading: boom')) });
  const outcome = await processReading(deps, { ...ROW, attempt: 2 });
  assert.deepEqual(outcome, { status: 'failed', error: FAILURES.internal, provider: false });
  assert.deepEqual(calls.finish[0], ['r1', 'failed', FAILURES.internal, 'claude-haiku-test']);
});

Deno.test('an unreadable photo fails at once, with its reason', async () => {
  const { deps, calls } = fakeDeps({ read: () => Promise.reject(new UnreadableError(NOTHING_TO_READ)) });
  assert.deepEqual(await processReading(deps, ROW), { status: 'failed', error: NOTHING_TO_READ, provider: false });
  assert.equal(calls.finish[0][1], 'failed');
});

Deno.test('a deleted task, a removed photo or one too large fails without reading', async () => {
  let downloads = 0;
  const base = { download: async () => (downloads++, '') };
  for (const [ctx, error] of [
    [{ ...CTX, task: null }, FAILURES.taskGone],
    [{ ...CTX, photo: null }, FAILURES.photoGone],
    [{ ...CTX, photo: { ...CTX.photo!, sizeBytes: 5 * 1024 * 1024 } }, TOO_LARGE],
  ] as const) {
    const { deps, calls } = fakeDeps({ ...base, load: async () => ctx });
    assert.deepEqual(await processReading(deps, ROW), { status: 'failed', error, provider: false });
    assert.equal(calls.read.length, 0);
  }
  assert.equal(downloads, 0);
});

Deno.test('a sort failure does not undo a done reading', async () => {
  const { deps } = fakeDeps({ sort: () => Promise.reject(new Error('sort down')) });
  assert.equal((await processReading(deps, ROW)).status, 'done');
});

Deno.test('the device call: bad input, another owner, a claim conflict', async () => {
  const { deps } = fakeDeps({}, []);
  assert.equal((await handleReading(deps, OWNER, { attachmentId: 'nope' })).status, 400);
  assert.equal((await handleReading(deps, OWNER, null)).status, 400);
  assert.equal((await handleReading(deps, OTHER, { attachmentId: ATTACHMENT })).status, 404);
  assert.equal((await handleReading(deps, OWNER, { attachmentId: 'a1430000-0000-4000-8000-000000000009' })).status, 404);
  assert.deepEqual(await handleReading(deps, OWNER, { attachmentId: ATTACHMENT }), {
    status: 409,
    body: { error: 'this photo is already being read or was read' },
  });
});

Deno.test('the device call reads its claimed reading; a provider failure is a 503', async () => {
  assert.deepEqual(await handleReading(fakeDeps().deps, OWNER, { attachmentId: ATTACHMENT }), { status: 200, body: { status: 'done' } });
  const down = fakeDeps({ read: () => Promise.reject(new ProviderError('claude', 'x')) }).deps;
  assert.deepEqual(await handleReading(down, OWNER, { attachmentId: ATTACHMENT }), {
    status: 503,
    body: { status: 'queued', error: FAILURES.provider },
  });
  const claimFails = fakeDeps({ claim: () => Promise.reject(new Error('db down')) }).deps;
  assert.equal((await handleReading(claimFails, OWNER, { attachmentId: ATTACHMENT })).status, 503);
});

Deno.test('the sweep writes one job_runs row per owner with counts, even with nothing to do', async () => {
  const idle = fakeDeps({ owners: async () => [OWNER, OTHER] }, []);
  assert.deepEqual(await sweep(idle.deps), { claimed: 0, done: 0, failed: 0, retrying: 0 });
  assert.deepEqual(idle.calls.runs.map((r) => [r.owner_id, r.job_name, r.status, r.detail]), [
    [OWNER, 'photo-reading', 'ok', 'No photos waiting'],
    [OTHER, 'photo-reading', 'ok', 'No photos waiting'],
  ]);

  let n = 0;
  const mixed = fakeDeps(
    {
      read: () => {
        n++;
        if (n === 2) return Promise.reject(new UnreadableError(NOTHING_TO_READ));
        return Promise.resolve({ reading: { items: ['x'], confident: true }, model: 'm' });
      },
    },
    [ROW, { ...ROW, id: 'r2' }, { ...ROW, id: 'r3', owner_id: OTHER }],
  );
  mixed.deps.owners = async () => [OWNER, OTHER];
  assert.deepEqual(await sweep(mixed.deps), { claimed: 3, done: 2, failed: 1, retrying: 0 });
  assert.deepEqual(mixed.calls.runs.map((r) => [r.owner_id, r.status, r.detail]), [
    [OWNER, 'ok', 'Read 2 photos: 1 done, 1 failed, 0 to retry'],
    [OTHER, 'ok', 'Read 1 photo: 1 done, 0 failed, 0 to retry'],
  ]);
});

Deno.test('the sweep reports a down AI service, and a failed claim, as failed runs', async () => {
  const down = fakeDeps({ read: () => Promise.reject(new ProviderError('claude', 'x')) });
  await sweep(down.deps);
  assert.deepEqual([down.calls.runs[0].status, down.calls.runs[0].detail], ['failed', 'Read 1 photo: 0 done, 0 failed, 1 to retry (the AI service was unavailable)']);
  const broken = fakeDeps({ claim: () => Promise.reject(new Error('db down')) });
  await sweep(broken.deps);
  assert.deepEqual([broken.calls.runs[0].status, broken.calls.runs[0].detail], ['failed', 'Sweep failed: claiming readings failed: db down']);
});

Deno.test('cron secret checks', () => {
  assert.equal(cronCaller(null, 'secret'), 'device');
  assert.equal(cronCaller('secret', 'secret'), 'cron');
  assert.equal(cronCaller('wrong', 'secret'), 'refused');
  assert.equal(cronCaller('secret', undefined), 'refused');
  assert.equal(cronCaller('', ''), 'refused');
});
