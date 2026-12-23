// Photo capture (S-14, FR-005): the owner captures a photo or screenshot with a note, and the
// read-photo function reads it onto the task with the app's AI. The task is saved on the device
// first (the note, or "Photo from 23 Dec"), with the photo as its first attachment; the reading
// comes later, from the server. Pure: the rules and labels the screens use, unit-tested here.
import type { ReadMode } from '@/lib/attachments';

/** Photos the reader takes (after the device's compression every photo is a JPEG; a GIF is kept as it is). */
export const READABLE_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];

export const NOT_READABLE_MESSAGE = 'Only JPEG, PNG and WebP photos can be read.';
/** The largest photo the server reads (MAX_IMAGE_BYTES in supabase/functions/_shared/image.ts). */
export const MAX_READ_BYTES = 4 * 1024 * 1024;
export const TOO_LARGE_TO_READ_MESSAGE = 'This photo is too large to read (over 4 MB). Try a smaller one or a screenshot.';

/** Why a prepared photo can't be read, or null when it can. */
export function readProblem(mimeType: string, sizeBytes: number): string | null {
  if (!canReadPhoto(mimeType)) return NOT_READABLE_MESSAGE;
  if (sizeBytes > MAX_READ_BYTES) return TOO_LARGE_TO_READ_MESSAGE;
  return null;
}

export function canReadPhoto(mimeType: string): boolean {
  return READABLE_TYPES.includes(mimeType);
}

/** Longest title a capture's note gives (the server's and the AI's limit). */
const TITLE_MAX = 200;

/**
 * A photo capture's title and raw input: the note on one line, or "Photo from 23 Dec" (the day
 * in `timeZone`, the device's when not given) when nothing was typed.
 */
export function photoCaptureTitle(note: string, now: Date, timeZone?: string): string {
  const line = note.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX).trim();
  if (line) return line;
  let day: string;
  try {
    day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone }).format(now);
  } catch {
    day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(now);
  }
  return `Photo from ${day}`;
}

// --- Readings -----------------------------------------------------------------------------------

export type PhotoReadingStatus = 'queued' | 'running' | 'done' | 'failed';

/** A row of public.photo_readings, as the task screen reads it (not synced). */
export type PhotoReading = {
  id: string;
  attachmentId: string;
  mode: ReadMode;
  status: PhotoReadingStatus;
  error: string | null;
  createdAt: string;
};

const STATUSES = new Set<string>(['queued', 'running', 'done', 'failed']);

/** A server row as a reading, or null when it isn't one. */
export function photoReadingOf(row: Record<string, unknown>): PhotoReading | null {
  const { id, attachment_id: attachmentId, mode, status, error, created_at: createdAt } = row;
  if (typeof id !== 'string' || typeof attachmentId !== 'string' || typeof createdAt !== 'string') return null;
  if ((mode !== 'new' && mode !== 'add') || typeof status !== 'string' || !STATUSES.has(status)) return null;
  return { id, attachmentId, mode, status: status as PhotoReadingStatus, error: typeof error === 'string' ? error : null, createdAt };
}

/** How long the task screen keeps asking for news of an active reading. */
export const READING_POLL_FOR_MS = 3 * 60_000;
export const READING_POLL_MS = 5_000;

export function isReadingActive(reading: Pick<PhotoReading, 'status'> | null | undefined): boolean {
  return reading?.status === 'queued' || reading?.status === 'running';
}

/** A photo on its way up that will be read (the queue's item). */
export type QueuedRead = { readMode?: ReadMode; state: 'waiting' | 'uploading' | 'failed'; error?: string };

export type ReadingView =
  | { kind: 'none' }
  | { kind: 'uploading'; text: string }
  | { kind: 'reading'; text: string }
  | { kind: 'failed'; text: string; reason: string | null; canRetry: boolean };

export const FAILED_TEXT = 'Couldn’t read the photo';

/**
 * What the task screen shows about its photo: while a photo to read is still on its way up, the
 * queue's state; "Reading the photo…" while queued or running; nothing once done; on failure,
 * "Couldn't read the photo", the reason, and Try again (online only).
 */
export function readingView(reading: PhotoReading | null, queued: readonly QueuedRead[], online: boolean): ReadingView {
  const waiting = queued.find((q) => q.readMode !== undefined);
  if (waiting) {
    if (waiting.state === 'failed') return { kind: 'uploading', text: `The photo couldn’t upload, so it can’t be read yet. ${waiting.error ?? ''}`.trim() };
    return { kind: 'uploading', text: waiting.state === 'uploading' ? 'Uploading the photo to read it…' : 'The photo will be read once it’s uploaded.' };
  }
  if (!reading) return { kind: 'none' };
  if (isReadingActive(reading)) return { kind: 'reading', text: 'Reading the photo…' };
  if (reading.status === 'failed') return { kind: 'failed', text: FAILED_TEXT, reason: reading.error, canRetry: online };
  return { kind: 'none' };
}

/** The attachment ids a push sent with a photo to read: each gets one read-photo call. */
export function photosToRead(sent: readonly { entity: string; row_id: string; fields: Record<string, unknown> }[]): string[] {
  const ids = sent.filter((c) => c.entity === 'task_attachment' && (c.fields.read_mode === 'new' || c.fields.read_mode === 'add')).map((c) => c.row_id);
  return [...new Set(ids)];
}
