// attachments-purge (S-15): what the nightly clean-up deletes, and the run itself.
// * A file is deleted once every row pointing at it went away (removed, or its task deleted) more
//   than 30 days ago: until then Undo / restore still works. A file shared with a live row (a
//   repeat copy) is kept.
// * A file no row points to (an upload whose row never arrived) is deleted after 30 days: the
//   device uploads first and its row may wait in the outbox while it is offline (review F1).
// Rows are marked purged only after their files were deleted; a failed batch keeps its rows, so
// the next night tries again. One job_runs row per owner says what happened.

export const KEEP_REMOVED_MS = 30 * 24 * 60 * 60 * 1000;
export const ORPHAN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const BATCH = 100;

export type PurgeFacts = {
  owners: string[];
  /** Unpurged rows: their file, and when they went away (null while live). */
  rows: { file_path: string; gone_at: string | null }[];
  /** Every file in the bucket. */
  objects: { name: string; created_at: string }[];
};

export type PurgeDeps = {
  facts(): Promise<PurgeFacts>;
  /** Every owner, for the failed run when the facts can't be read. */
  owners(): Promise<string[]>;
  /** Deletes files from the bucket; throws when the storage refuses. */
  remove(paths: string[]): Promise<void>;
  /** Marks the rows of these files purged; returns how many rows. */
  markPurged(paths: string[]): Promise<number>;
  logRun(owner: string, status: 'ok' | 'failed', detail: string): Promise<void>;
  now(): number;
};

/** The files to delete: expired (every row gone for 30 days) and orphans (no row, over 30 days old). */
export function choosePaths(facts: PurgeFacts, now: number): { expired: string[]; orphans: string[] } {
  const live = new Set<string>();
  const gone = new Set<string>();
  for (const row of facts.rows) {
    const goneAt = row.gone_at ? Date.parse(row.gone_at) : NaN;
    if (Number.isFinite(goneAt) && goneAt <= now - KEEP_REMOVED_MS) gone.add(row.file_path);
    else live.add(row.file_path);
  }
  const expired = [...gone].filter((p) => !live.has(p)).sort();
  const known = new Set(facts.rows.map((r) => r.file_path));
  const orphans = facts.objects
    .filter((o) => !known.has(o.name) && Date.parse(o.created_at) <= now - ORPHAN_AFTER_MS)
    .map((o) => o.name)
    .sort();
  return { expired, orphans };
}

/** The owner a file belongs to: the first folder of its path. */
const ownerOf = (path: string) => path.split('/')[0];

type Tally = { files: number; leftovers: number; failed: number; reason: string | null };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function detailOf(t: Tally): string {
  const done: string[] = [];
  if (t.files > 0) done.push(`deleted ${plural(t.files, 'file', 'files')} removed over 30 days ago`);
  if (t.leftovers > 0) done.push(`deleted ${plural(t.leftovers, 'left-over upload', 'left-over uploads')}`);
  if (t.failed > 0) {
    const what = `Could not delete ${plural(t.failed, 'file', 'files')}${t.reason ? ` (${t.reason})` : ''}`;
    return (done.length > 0 ? `${what}; ${done.join(', ')}` : what).slice(0, 500);
  }
  if (done.length === 0) return 'Nothing to clean up';
  const text = done.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One clean-up run. Writes one job_runs row per owner; returns the totals. */
export async function purge(deps: PurgeDeps) {
  // Without the facts nothing is deleted: every owner gets a failed run, then the error goes back.
  let facts: PurgeFacts;
  try {
    facts = await deps.facts();
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    const owners = await deps.owners().catch(() => [] as string[]);
    for (const owner of owners) await deps.logRun(owner, 'failed', `Could not read the attachments (${reason})`);
    throw error;
  }
  const { expired, orphans } = choosePaths(facts, deps.now());
  const isOrphan = new Set(orphans);
  const tallies = new Map<string, Tally>(facts.owners.map((o) => [o, { files: 0, leftovers: 0, failed: 0, reason: null }]));
  const tally = (path: string) => {
    const owner = ownerOf(path);
    if (!tallies.has(owner)) tallies.set(owner, { files: 0, leftovers: 0, failed: 0, reason: null });
    return tallies.get(owner)!;
  };

  const all = [...expired, ...orphans];
  let marked = 0;
  for (let i = 0; i < all.length; i += BATCH) {
    const batch = all.slice(i, i + BATCH);
    const rowsOf = batch.filter((p) => !isOrphan.has(p));
    try {
      await deps.remove(batch);
      // A failed mark after a delete heals the next night: the rows still look expired, the
      // delete finds nothing, and the mark is tried again.
      if (rowsOf.length > 0) {
        try {
          marked += await deps.markPurged(rowsOf);
        } catch (error) {
          throw new Error(`files deleted, rows not yet marked: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      for (const path of batch) {
        const t = tally(path);
        t.failed++;
        t.reason ??= reason;
      }
      continue;
    }
    for (const path of batch) {
      const t = tally(path);
      if (isOrphan.has(path)) t.leftovers++;
      else t.files++;
    }
  }

  for (const [owner, t] of tallies) await deps.logRun(owner, t.failed > 0 ? 'failed' : 'ok', detailOf(t));
  const sum = (k: 'files' | 'leftovers' | 'failed') => [...tallies.values()].reduce((n, t) => n + t[k], 0);
  return { deleted: sum('files'), leftovers: sum('leftovers'), failed: sum('failed'), rowsMarked: marked };
}
