import assert from 'node:assert/strict';

import { BATCH, choosePaths, purge, type PurgeDeps, type PurgeFacts } from './purge.ts';

const OWNER = '1a000000-0000-4000-8000-000000000001';
const NOW = Date.parse('2027-03-01T03:30:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();
const path = (name: string) => `${OWNER}/${name}`;

function facts(extra: Partial<PurgeFacts> = {}): PurgeFacts {
  return { owners: [OWNER], rows: [], objects: [], ...extra };
}

function fakeDeps(f: PurgeFacts, failOn: (paths: string[]) => boolean = () => false) {
  const calls = { removed: [] as string[][], marked: [] as string[][], runs: [] as [string, string, string][] };
  const deps: PurgeDeps = {
    facts: () => Promise.resolve(f),
    owners: () => Promise.resolve(f.owners),
    remove: (paths) => {
      if (failOn(paths)) return Promise.reject(new Error('storage unavailable'));
      calls.removed.push(paths);
      return Promise.resolve();
    },
    markPurged: (paths) => {
      calls.marked.push(paths);
      return Promise.resolve(paths.length);
    },
    logRun: (owner, status, detail) => {
      calls.runs.push([owner, status, detail]);
      return Promise.resolve();
    },
    now: () => NOW,
  };
  return { deps, calls };
}

Deno.test('only files whose every row went away over 30 days ago are expired', () => {
  const chosen = choosePaths(
    facts({
      rows: [
        { file_path: path('old'), gone_at: daysAgo(31) },
        { file_path: path('recent'), gone_at: daysAgo(29) },
        { file_path: path('live'), gone_at: null },
      ],
    }),
    NOW,
  );
  assert.deepEqual(chosen.expired, [path('old')]);
});

Deno.test('a file shared with a live repeat copy is kept', () => {
  const chosen = choosePaths(
    facts({
      rows: [
        { file_path: path('shared'), gone_at: daysAgo(60) },
        { file_path: path('shared'), gone_at: null },
        { file_path: path('both-gone'), gone_at: daysAgo(40) },
        { file_path: path('both-gone'), gone_at: daysAgo(35) },
      ],
    }),
    NOW,
  );
  assert.deepEqual(chosen.expired, [path('both-gone')]);
});

Deno.test('a file with no row is deleted after 30 days, a newer one is kept (its row may still be in an offline outbox)', () => {
  const chosen = choosePaths(
    facts({
      rows: [{ file_path: path('known'), gone_at: null }],
      objects: [
        { name: path('known'), created_at: daysAgo(10) },
        { name: path('stray'), created_at: daysAgo(31) },
        { name: path('offline-for-a-week'), created_at: daysAgo(7) },
      ],
    }),
    NOW,
  );
  assert.deepEqual(chosen.orphans, [path('stray')]);
  assert.deepEqual(chosen.expired, []);
});

Deno.test('a run deletes, then marks only the rows of deleted files, and reports counts', async () => {
  const { deps, calls } = fakeDeps(
    facts({
      rows: [{ file_path: path('old'), gone_at: daysAgo(31) }],
      objects: [
        { name: path('old'), created_at: daysAgo(40) },
        { name: path('stray'), created_at: daysAgo(40) },
      ],
    }),
  );
  const result = await purge(deps);
  assert.deepEqual(calls.removed, [[path('old'), path('stray')]]);
  assert.deepEqual(calls.marked, [[path('old')]]);
  assert.deepEqual(result, { deleted: 1, leftovers: 1, failed: 0, rowsMarked: 1 });
  assert.deepEqual(calls.runs, [[OWNER, 'ok', 'Deleted 1 file removed over 30 days ago, deleted 1 left-over upload']]);
});

Deno.test('nothing to do still writes an ok run (the heartbeat)', async () => {
  const { deps, calls } = fakeDeps(facts());
  await purge(deps);
  assert.deepEqual(calls.removed, []);
  assert.deepEqual(calls.runs, [[OWNER, 'ok', 'Nothing to clean up']]);
});

Deno.test('works in batches of 100; a failed batch keeps its rows and fails the run', async () => {
  const rows = Array.from({ length: BATCH + 5 }, (_, i) => ({ file_path: path(`f${String(i).padStart(3, '0')}`), gone_at: daysAgo(31) }));
  const second = rows.slice(BATCH).map((r) => r.file_path);
  const { deps, calls } = fakeDeps(facts({ rows }), (paths) => paths.includes(second[0]));
  const result = await purge(deps);
  assert.equal(calls.removed.length, 1);
  assert.equal(calls.removed[0].length, BATCH);
  // Rows of the failed batch are not marked.
  assert.deepEqual(calls.marked.flat().filter((p) => second.includes(p)), []);
  assert.deepEqual(result, { deleted: BATCH, leftovers: 0, failed: 5, rowsMarked: BATCH });
  assert.equal(calls.runs[0][1], 'failed');
  assert.equal(calls.runs[0][2], 'Could not delete 5 files (storage unavailable); deleted 100 files removed over 30 days ago');
});

Deno.test('a failed mark still writes a failed run, and is not counted as deleted', async () => {
  const { deps, calls } = fakeDeps(facts({ rows: [{ file_path: path('old'), gone_at: daysAgo(31) }] }));
  deps.markPurged = () => Promise.reject(new Error('database busy'));
  const result = await purge(deps);
  assert.deepEqual(result, { deleted: 0, leftovers: 0, failed: 1, rowsMarked: 0 });
  assert.equal(calls.runs[0][1], 'failed');
  assert.match(calls.runs[0][2], /files deleted, rows not yet marked: database busy/);
});

Deno.test('facts that cannot be read give every owner a failed run, then the error', async () => {
  const { deps, calls } = fakeDeps(facts());
  deps.facts = () => Promise.reject(new Error('read attachments: timeout'));
  await assert.rejects(purge(deps), /timeout/);
  assert.deepEqual(calls.runs, [[OWNER, 'failed', 'Could not read the attachments (read attachments: timeout)']]);
  assert.deepEqual(calls.removed, []);
});
