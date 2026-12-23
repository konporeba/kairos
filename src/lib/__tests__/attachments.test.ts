import {
  ATTACHMENT_MAX_BYTES,
  attachmentEntity,
  attachmentKind,
  attachmentsOf,
  canAddAttachment,
  formatBytes,
  isAttachmentType,
  queuedLabel,
  storageSummary,
  type TaskAttachment,
} from '@/lib/attachments';
import { type Change, overlay } from '@/lib/sync-model';

const OWNER = '15200000-0000-4000-8000-000000000001';
const row = (over: Partial<TaskAttachment> = {}): TaskAttachment => ({
  id: 'a1', taskId: 't1', filePath: `${OWNER}/f1`, name: 'Gwarancja.pdf', mimeType: 'application/pdf', sizeBytes: 2000,
  removedAt: null, purgedAt: null, readMode: null, createdAt: '2027-01-17T09:00:00.000Z',
  fieldEditedAt: { task_id: '2027-01-17T09:00:00.000Z' }, fieldSource: { task_id: 'owner' }, ...over,
});
const change = (rowId: string, editedAt: string, fields: Change['fields'], source: Change['source'] = 'owner'): Change => ({
  id: `c-${rowId}-${editedAt}-${source}`, entity: 'task_attachment', row_id: rowId, edited_at: editedAt, source, fields,
});

describe('attachment entity', () => {
  it('reads a server row, sizes as numbers', () => {
    expect(
      attachmentEntity.fromRow({
        id: 'a1', task_id: 't1', file_path: `${OWNER}/f1`, name: 'x.pdf', mime_type: 'application/pdf', size_bytes: '2048',
        removed_at: null, purged_at: null, created_at: '2027-01-17T09:00:00Z', field_edited_at: null, field_source: null,
      }),
    ).toMatchObject({ id: 'a1', taskId: 't1', sizeBytes: 2048, removedAt: null, fieldEditedAt: {}, fieldSource: {} });
  });

  it('creates a row from a queued add, and refuses one that lacks what an insert needs', () => {
    const fields = { task_id: 't1', file_path: `${OWNER}/f1`, name: '  Scan.jpg ', mime_type: 'image/jpeg', size_bytes: 900 };
    const [made] = overlay(attachmentEntity, [], [change('a1', '2027-01-17T09:00:00.000Z', fields)]);
    expect(made).toMatchObject({ id: 'a1', taskId: 't1', name: 'Scan.jpg', mimeType: 'image/jpeg', sizeBytes: 900, pending: true });
    expect(overlay(attachmentEntity, [], [change('a2', '2027-01-17T09:00:00.000Z', { ...fields, mime_type: 'application/zip' })])).toEqual([]);
    expect(overlay(attachmentEntity, [], [change('a3', '2027-01-17T09:00:00.000Z', { ...fields, size_bytes: ATTACHMENT_MAX_BYTES + 1 })])).toEqual([]);
    expect(overlay(attachmentEntity, [], [change('a4', '2027-01-17T09:00:00.000Z', { removed_at: null })])).toEqual([]);
  });

  it('Remove and Undo: later edit wins; nothing else changes; the AI never does it', () => {
    const removed = overlay(attachmentEntity, [row()], [change('a1', '2027-01-17T10:00:00.000Z', { removed_at: '2027-01-17T10:00:00.000Z' })])[0];
    expect(removed.removedAt).toBe('2027-01-17T10:00:00.000Z');
    const stale = overlay(attachmentEntity, [removed], [change('a1', '2027-01-17T09:30:00.000Z', { removed_at: null })])[0];
    expect(stale.removedAt).toBe('2027-01-17T10:00:00.000Z');
    const undone = overlay(attachmentEntity, [removed], [change('a1', '2027-01-17T11:00:00.000Z', { removed_at: null })])[0];
    expect(undone.removedAt).toBeNull();
    expect(overlay(attachmentEntity, [row()], [change('a1', '2027-01-17T12:00:00.000Z', { name: 'renamed.pdf' })])[0].name).toBe('Gwarancja.pdf');
    expect(overlay(attachmentEntity, [row()], [change('a1', '2027-01-17T12:00:00.000Z', { removed_at: '2027-01-17T12:00:00.000Z' }, 'ai')])[0].removedAt).toBeNull();
  });

  it('a purged file cannot come back, and is not kept on the device', () => {
    const purged = row({ removedAt: '2027-01-01T00:00:00.000Z', purgedAt: '2027-02-01T00:00:00.000Z' });
    expect(overlay(attachmentEntity, [purged], [change('a1', '2027-02-02T00:00:00.000Z', { removed_at: null })])[0].removedAt).not.toBeNull();
    expect(attachmentEntity.keep(purged, new Date())).toBe(false);
    expect(attachmentEntity.keep(row({ removedAt: '2027-01-01T00:00:00.000Z' }), new Date())).toBe(true);
  });
});

describe('attachmentsOf', () => {
  it('lists a task\'s live attachments, oldest first', () => {
    const rows = [
      row({ id: 'b', createdAt: '2027-01-17T10:00:00.000Z' }),
      row({ id: 'a', createdAt: '2027-01-17T09:00:00.000Z' }),
      row({ id: 'new', createdAt: null }),
      row({ id: 'gone', removedAt: '2027-01-17T11:00:00.000Z' }),
      row({ id: 'other', taskId: 't2' }),
    ];
    expect(attachmentsOf('t1', rows).map((a) => a.id)).toEqual(['a', 'b', 'new']);
  });
});

describe('types and sizes', () => {
  it('takes the bucket\'s types only', () => {
    expect(isAttachmentType('application/pdf')).toBe(true);
    expect(isAttachmentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
    expect(isAttachmentType('application/zip')).toBe(false);
    expect(isAttachmentType('toString')).toBe(false);
  });

  it('formats sizes', () => {
    expect(formatBytes(900)).toBe('900 B');
    expect(formatBytes(820 * 1024)).toBe('820 KB');
    expect(formatBytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(formatBytes(12 * 1024 * 1024)).toBe('12 MB');
  });
});

describe('the attachments list (task screen states)', () => {
  it('names each kind of file', () => {
    expect(attachmentKind('image/jpeg')).toBe('Photo');
    expect(attachmentKind('application/pdf')).toBe('PDF');
    expect(attachmentKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('Word');
    expect(attachmentKind('application/vnd.ms-excel')).toBe('Excel');
    expect(attachmentKind('application/vnd.openxmlformats-officedocument.presentationml.presentation')).toBe('PowerPoint');
    expect(attachmentKind('text/csv')).toBe('CSV');
    expect(attachmentKind('text/plain')).toBe('Text');
  });

  it('says where a file on its way up is', () => {
    expect(queuedLabel({ state: 'waiting' })).toBe('Waiting to upload');
    expect(queuedLabel({ state: 'uploading' })).toBe('Uploading…');
    expect(queuedLabel({ state: 'failed', error: 'The server refused the file.' })).toBe('The server refused the file.');
    expect(queuedLabel({ state: 'failed' })).toBe('Couldn’t upload');
  });

  it('stops adding at 20, counting files still on their way up', () => {
    expect(canAddAttachment(19, 0)).toBe(true);
    expect(canAddAttachment(18, 2)).toBe(false);
    expect(canAddAttachment(20, 0)).toBe(false);
  });
});

describe('storage used on Account', () => {
  it('shows MB of 1 GB, warns from 800 MB, and says when full', () => {
    expect(storageSummary(0)).toEqual({ text: 'Attachments: 0 MB of 1 GB', warn: false, full: false });
    expect(storageSummary(799 * 1024 * 1024)).toMatchObject({ warn: false });
    expect(storageSummary(800 * 1024 * 1024)).toEqual({ text: 'Attachments: 800 MB of 1 GB', warn: true, full: false });
    expect(storageSummary(1024 * 1024 * 1024)).toMatchObject({ text: 'Attachments: 1,024 MB of 1 GB', full: true });
  });
});
