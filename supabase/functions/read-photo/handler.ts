// read-photo (S-14): runs one photo reading for the owner's device, or a sweep for the cron job.
// Each reading: claim → download the photo → read it with Claude → apply_photo_reading → finish
// done → sort the task. A failure gives the reading back for the sweep while an attempt is left
// (a reading is tried at most twice), else fails it with the reason the owner sees. Logs never
// hold image bytes or note text.
import { sameSecret } from '../_shared/http.ts';
import { ProviderError } from '../_shared/jev.ts';
import { type Mode, photoProblem, type Reading, type ReadPhotoInput, UnreadableError } from './read.ts';
export type ReadingRow = { id: string; owner_id: string; task_id: string; attachment_id: string; mode: Mode; attempt: number };

/** A reading is tried at most this many times (claim_photo_reading's limit). */
export const MAX_ATTEMPTS = 2;

/** What the owner sees when a reading fails for a reason they can't fix. */
export const FAILURES = {
  provider: 'The AI service was unavailable. Try again later.',
  taskGone: 'The task was deleted.',
  photoGone: 'The photo was removed.',
  internal: 'Something went wrong while reading the photo.',
} as const;

export type ReadingContext = {
  /** The live task and its live subtasks' titles; null when the task is gone. */
  task: { title: string; rawInput: string; subtasks: string[] } | null;
  /** The live attachment; null when it was removed or purged. */
  photo: { filePath: string; mimeType: string; sizeBytes: number } | null;
  today: string;
};

export type JobRun = { owner_id: string; job_name: 'photo-reading'; status: 'ok' | 'failed'; detail: string; started_at: string };

export type HandleDeps = {
  /** The reading of an attachment, or null. */
  findByAttachment: (attachmentId: string) => Promise<Pick<ReadingRow, 'id' | 'owner_id'> | null>;
  /** claim_photo_reading: the claimed readings (none when another call has them). */
  claim: (readingId: string | null, sweep: boolean) => Promise<ReadingRow[]>;
  load: (reading: ReadingRow) => Promise<ReadingContext>;
  /** The photo's bytes as base64. */
  download: (filePath: string) => Promise<string>;
  read: (input: ReadPhotoInput) => Promise<{ reading: Reading; model: string }>;
  /** apply_photo_reading. */
  apply: (readingId: string, reading: Reading & { model: string }) => Promise<unknown>;
  /** finish_photo_reading: true when it wrote. */
  finish: (readingId: string, status: 'done' | 'failed' | 'queued', error: string | null, model: string | null) => Promise<boolean>;
  /** Sorts the task with AI after its reading (in the background; a failure is the sort sweep's). */
  sort: (owner: string, taskId: string) => Promise<void>;
  owners: () => Promise<string[]>;
  logRun: (row: JobRun) => Promise<void>;
  now: () => Date;
};

export type Outcome =
  | { status: 'done'; model: string }
  | { status: 'failed' | 'queued'; error: string; provider: boolean };

/** Reads, applies and finishes one claimed reading. Never throws. */
export async function processReading(deps: HandleDeps, reading: ReadingRow): Promise<Outcome> {
  let outcome: Outcome;
  let model: string | null = null;
  try {
    const ctx = await deps.load(reading);
    if (!ctx.task) throw new UnreadableError(FAILURES.taskGone);
    if (!ctx.photo) throw new UnreadableError(FAILURES.photoGone);
    const problem = photoProblem(ctx.photo.mimeType, ctx.photo.sizeBytes);
    if (problem) throw new UnreadableError(problem);
    const image = await deps.download(ctx.photo.filePath);
    const result = await deps.read({
      image,
      mediaType: ctx.photo.mimeType as ReadPhotoInput['mediaType'],
      note: reading.mode === 'new' ? ownerNote(ctx.task.rawInput) : ctx.task.title,
      mode: reading.mode,
      today: ctx.today,
      existing: { title: ctx.task.title, subtasks: ctx.task.subtasks },
    });
    model = result.model;
    await deps.apply(reading.id, { ...result.reading, model: result.model });
    outcome = { status: 'done', model: result.model };
  } catch (error) {
    const unreadable = error instanceof UnreadableError;
    const provider = error instanceof ProviderError;
    // Never the photo or the note: only what kind of failure it was.
    console.error('read-photo: reading failed', unreadable ? 'unreadable' : provider ? (error as ProviderError).message : error instanceof Error ? error.message : String(error));
    const message = unreadable ? (error as Error).message : provider ? FAILURES.provider : FAILURES.internal;
    const last = unreadable || reading.attempt >= MAX_ATTEMPTS;
    outcome = { status: last ? 'failed' : 'queued', error: message, provider };
  }

  try {
    const wrote = await deps.finish(reading.id, outcome.status, outcome.status === 'done' ? null : outcome.error, model);
    if (!wrote) console.error('read-photo: the reading was no longer running');
  } catch (error) {
    // The reading stays running: the sweep retries it after 3 minutes (apply runs once).
    console.error('read-photo: finishing failed', error instanceof Error ? error.message : String(error));
    return outcome.status === 'done' ? outcome : { ...outcome, status: 'queued' };
  }

  if (outcome.status === 'done') {
    try {
      await deps.sort(reading.owner_id, reading.task_id);
    } catch (error) {
      console.error('read-photo: sorting failed (the ai-sort sweep retries)', error instanceof Error ? error.message : String(error));
    }
  }
  return outcome;
}

/** The app's stand-in title for a photo captured without a note (photoCaptureTitle in src/lib/photo-capture.ts). */
const PLACEHOLDER = /^Photo from \d{1,2} \p{L}{3,5}\.?$/u;

/** What the owner typed with a new photo: nothing when the capture holds only the stand-in title. */
export function ownerNote(rawInput: string): string {
  return PLACEHOLDER.test(rawInput.trim()) ? '' : rawInput;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readAttachmentId(body: unknown): { attachmentId: string } | { problem: string } {
  const id = body && typeof body === 'object' ? (body as Record<string, unknown>).attachmentId : undefined;
  return typeof id === 'string' && UUID.test(id) ? { attachmentId: id } : { problem: 'attachmentId must be a uuid' };
}

/**
 * The device's call: the reading of the owner's attachment, read now. 400 bad input, 404 no
 * reading (yet) or another owner's, 409 already being read or finished, 503 when the AI service
 * failed (the reading is given back or failed).
 */
export async function handleReading(deps: HandleDeps, owner: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const input = readAttachmentId(body);
  if ('problem' in input) return { status: 400, body: { error: input.problem } };
  let claimed: ReadingRow[];
  try {
    const reading = await deps.findByAttachment(input.attachmentId);
    if (!reading || reading.owner_id !== owner) return { status: 404, body: { error: 'no such photo reading' } };
    claimed = await deps.claim(reading.id, false);
  } catch (error) {
    console.error('read-photo: claiming failed', error instanceof Error ? error.message : String(error));
    return { status: 503, body: { error: 'reading the photo failed' } };
  }
  if (claimed.length === 0) return { status: 409, body: { error: 'this photo is already being read or was read' } };
  const outcome = await processReading(deps, claimed[0]);
  if (outcome.status === 'done') return { status: 200, body: { status: 'done' } };
  return { status: outcome.provider ? 503 : 200, body: { status: outcome.status, error: outcome.error } };
}

/**
 * The sweep: claims up to 3 waiting readings (any owner) and reads them side by side. Writes one
 * job_runs row per owner, even with nothing to do (the heartbeat): failed when the claim failed
 * or the AI service was down.
 */
export async function sweep(deps: HandleDeps): Promise<{ claimed: number; done: number; failed: number; retrying: number }> {
  const startedAt = deps.now().toISOString();
  let claimed: ReadingRow[] = [];
  let problem: string | null = null;
  const outcomes = new Map<string, Outcome[]>();
  try {
    claimed = await deps.claim(null, true);
    const results = await Promise.all(claimed.map((r) => processReading(deps, r)));
    results.forEach((o, i) => outcomes.set(claimed[i].owner_id, [...(outcomes.get(claimed[i].owner_id) ?? []), o]));
  } catch (error) {
    problem = `claiming readings failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  let owners: string[];
  try {
    owners = await deps.owners();
  } catch (error) {
    problem ??= `listing owners failed: ${error instanceof Error ? error.message : String(error)}`;
    owners = [...new Set(claimed.map((r) => r.owner_id))];
  }

  let done = 0;
  let failed = 0;
  let retrying = 0;
  for (const owner of owners) {
    const mine = outcomes.get(owner) ?? [];
    const ok = mine.filter((o) => o.status === 'done').length;
    const bad = mine.filter((o) => o.status === 'failed').length;
    const again = mine.filter((o) => o.status === 'queued').length;
    done += ok;
    failed += bad;
    retrying += again;
    const providerDown = mine.some((o) => o.status !== 'done' && o.provider);
    const status = problem || providerDown ? 'failed' : 'ok';
    const detail = problem
      ? `Sweep failed: ${problem}`.slice(0, 500)
      : mine.length === 0
        ? 'No photos waiting'
        : `Read ${mine.length} photo${mine.length === 1 ? '' : 's'}: ${ok} done, ${bad} failed, ${again} to retry${providerDown ? ' (the AI service was unavailable)' : ''}`;
    try {
      await deps.logRun({ owner_id: owner, job_name: 'photo-reading', status, detail, started_at: startedAt });
    } catch (error) {
      console.error('photo-reading: could not record the run', error instanceof Error ? error.message : String(error));
    }
  }
  return { claimed: claimed.length, done, failed, retrying };
}

/** Who is calling: the cron job with the right secret, a cron header that doesn't match, or the device. */
export function cronCaller(header: string | null, expected: string | undefined): 'cron' | 'refused' | 'device' {
  if (header === null) return 'device';
  return expected && sameSecret(header, expected) ? 'cron' : 'refused';
}
