import { meetingSuggestionLabel } from '@/lib/ai-changes';
import { attachmentEntity } from '@/lib/attachments';
import {
  canReadPhoto,
  FAILED_TEXT,
  isReadingActive,
  photoCaptureTitle,
  type PhotoReading,
  photoReadingOf,
  photosToRead,
  readingView,
  readProblem,
  MAX_READ_BYTES,
  NOT_READABLE_MESSAGE,
  TOO_LARGE_TO_READ_MESSAGE,
} from '@/lib/photo-capture';
import { type Task, taskEntity } from '@/lib/tasks';

const NOW = new Date('2026-12-23T09:00:00.000Z');
const reading = (over: Partial<PhotoReading> = {}): PhotoReading => ({
  id: 'r1', attachmentId: 'a1', mode: 'new', status: 'queued', error: null, createdAt: '2026-12-23T09:00:00.000Z', ...over,
});

describe('photo capture title (S-14)', () => {
  it('is the note on one line, as typed', () => {
    expect(photoCaptureTitle('  boiler\n service  tomorrow ', NOW, 'Europe/Warsaw')).toBe('boiler service tomorrow');
    expect(photoCaptureTitle('x'.repeat(300), NOW).length).toBe(200);
  });

  it('is "Photo from <day>" in the time zone when nothing was typed', () => {
    expect(photoCaptureTitle('   ', NOW, 'Europe/Warsaw')).toBe('Photo from 23 Dec');
    expect(photoCaptureTitle('', new Date('2026-12-23T23:30:00.000Z'), 'Europe/Warsaw')).toBe('Photo from 24 Dec');
    expect(photoCaptureTitle('', NOW, 'Not/AZone')).toMatch(/^Photo from \d+ Dec$/);
  });

  it('reads JPEG, PNG and WebP only', () => {
    expect(canReadPhoto('image/jpeg')).toBe(true);
    expect(canReadPhoto('image/webp')).toBe(true);
    expect(canReadPhoto('image/gif')).toBe(false);
    expect(canReadPhoto('application/pdf')).toBe(false);
  });
});

describe('photo readings on the task screen (S-14)', () => {
  it('reads a server row, and refuses odd ones', () => {
    expect(photoReadingOf({ id: 'r1', attachment_id: 'a1', mode: 'add', status: 'failed', error: 'Nothing to read in the photo.', created_at: 'x' }))
      .toEqual({ id: 'r1', attachmentId: 'a1', mode: 'add', status: 'failed', error: 'Nothing to read in the photo.', createdAt: 'x' });
    expect(photoReadingOf({ id: 'r1', attachment_id: 'a1', mode: 'replace', status: 'done', created_at: 'x' })).toBeNull();
    expect(photoReadingOf({ id: 'r1', attachment_id: 'a1', mode: 'new', status: 'lost', created_at: 'x' })).toBeNull();
  });

  it('shows "Reading the photo…" while queued or running, nothing once done', () => {
    expect(readingView(reading(), [], true)).toEqual({ kind: 'reading', text: 'Reading the photo…' });
    expect(readingView(reading({ status: 'running' }), [], true).kind).toBe('reading');
    expect(readingView(reading({ status: 'done' }), [], true)).toEqual({ kind: 'none' });
    expect(readingView(null, [], true)).toEqual({ kind: 'none' });
    expect(isReadingActive(reading({ status: 'running' }))).toBe(true);
    expect(isReadingActive(reading({ status: 'failed' }))).toBe(false);
    expect(isReadingActive(null)).toBe(false);
  });

  it('a failed reading shows the reason and Try again, online only', () => {
    const failed = reading({ status: 'failed', error: 'Nothing to read in the photo.' });
    expect(readingView(failed, [], true)).toEqual({ kind: 'failed', text: FAILED_TEXT, reason: 'Nothing to read in the photo.', canRetry: true });
    expect(readingView(failed, [], false)).toMatchObject({ kind: 'failed', canRetry: false });
  });

  it('a photo still on its way up shows the queue\'s state, before any reading', () => {
    expect(readingView(null, [{ readMode: 'new', state: 'waiting' }], true)).toEqual({ kind: 'uploading', text: 'The photo will be read once it’s uploaded.' });
    expect(readingView(reading({ status: 'done' }), [{ readMode: 'add', state: 'uploading' }], true).kind).toBe('uploading');
    expect(readingView(null, [{ readMode: 'new', state: 'failed', error: 'The server refused the file.' }], true))
      .toEqual({ kind: 'uploading', text: 'The photo couldn’t upload, so it can’t be read yet. The server refused the file.' });
    expect(readingView(null, [{ state: 'waiting' }], true)).toEqual({ kind: 'none' });
  });

  it('a push asks for each photo to read once', () => {
    const change = (row_id: string, entity: string, fields: Record<string, unknown>) => ({ row_id, entity, fields });
    expect(photosToRead([
      change('a1', 'task_attachment', { read_mode: 'new' }),
      change('a2', 'task_attachment', {}),
      change('a1', 'task_attachment', { read_mode: 'new' }),
      change('a3', 'task_attachment', { read_mode: 'add' }),
      change('t1', 'task', { read_mode: 'new' }),
      change('a4', 'task_attachment', { removed_at: '2026-12-23T09:00:00.000Z' }),
    ])).toEqual(['a1', 'a3']);
  });
});

describe('photo labels and fields (S-14)', () => {
  it('asks keep? about a photo capture as "From photo · keep?"', () => {
    expect(meetingSuggestionLabel({ field: 'keep', after: true }, true)).toBe('From photo · keep?');
    expect(meetingSuggestionLabel({ field: 'keep', after: true })).toBe('From meeting · keep?');
  });

  it('a task keeps its capture kind from the server; older rows have none; the device never changes it', () => {
    const created = taskEntity.create('t1', { title: 'x', raw_input: 'x', captured_at: '2026-12-23T09:00:00.000Z', capture_kind: 'photo' }) as Task;
    expect(created.captureKind).toBe('photo');
    const old = { ...created } as Partial<Task>;
    delete old.captureKind;
    expect(taskEntity.normalise(old as Task).captureKind).toBeNull();
    const row = { ...created, fieldEditedAt: {}, fieldSource: {} };
    expect(taskEntity.mayApply?.(row, 'capture_kind', { id: 'c', entity: 'task', row_id: 't1', edited_at: '2030-01-01T00:00:00.000Z', source: 'owner', fields: { capture_kind: null } }, { capture_kind: null })).toBe(false);
  });

  it('an attachment keeps its read mode', () => {
    expect(attachmentEntity.create('a1', { task_id: 't1', file_path: 'o/a1', name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 10, read_mode: 'new' })).toMatchObject({ readMode: 'new' });
    expect(attachmentEntity.create('a1', { task_id: 't1', file_path: 'o/a1', name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 10 })).toMatchObject({ readMode: null });
  });
});

describe('which photos can be read (S-14)', () => {
  it('refuses a non-readable type, and one over the server\'s 4 MB limit, before saving', () => {
    expect(readProblem('image/jpeg', MAX_READ_BYTES)).toBeNull();
    expect(readProblem('image/gif', 1000)).toBe(NOT_READABLE_MESSAGE);
    expect(readProblem('image/png', MAX_READ_BYTES + 1)).toBe(TOO_LARGE_TO_READ_MESSAGE);
  });
});
