// attachments-purge (S-15): what the nightly clean-up deletes, and the run itself.
// * A file is deleted once every row pointing at it went away (removed, or its task deleted) more
//   than 30 days ago: until then Undo / restore still works. A file shared with a live row (a
//   repeat copy) is kept.
// * A file no row points to (an upload whose row never arrived) is deleted after 1 day.
// Rows are marked purged only after their files were deleted; a failed batch keeps its rows, so
// the next night tries again. One job_runs row per owner says what happened.

export const KEEP_REMOVED_MS = 30 * 24 * 60 * 60 * 1000;
export const ORPHAN_AFTER_MS = 24 * 60 * 60 * 1000;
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
  /** Deletes files from the bucket; throws when the storage refuses. */
  remove(paths: string[]): Promise<void>;
  /** Marks the rows of these files purged; returns how many rows. */
  markPurged(paths: string[]): Promise<number>;
  logRun(owner: string, status: 'ok' | 'failed', detail: string): Promise<void>;
  now(): number;
};

/** The files to delete: expired (every row gone for 30 days) and orphans (no row, over 1 day old). */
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
  // Without the facts nothing is deleted and no owner is known: the error goes back to the caller,
  // and the missing run shows as late on Account → Scheduled jobs.
  const facts = await deps.facts();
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
    try {
      await deps.remove(batch);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      for (const path of batch) {
        const t = tally(path);
        t.failed++;
        t.reason ??= reason;
      }
      continue;
    }
    const rowsOf = batch.filter((p) => !isOrphan.has(p));
    if (rowsOf.length > 0) marked += await deps.markPurged(rowsOf);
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
