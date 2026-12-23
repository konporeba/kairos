// Files attached to tasks (S-15, FR-013): the synced link rows and the limits the app keeps to.
// A row links one task to one file in the private `attachments` bucket (<owner_id>/<file_id>); a
// repeat copy links the same file with a row of its own (made by the server). The device uploads
// the file first and queues the row after (src/lib/attachment-queue*). Rules mirror the server's
// sync.apply_task_attachment_change: the owner only; after the insert only removed_at changes
// (Remove / Undo, later edit wins); purged_at is the server's. Pure: no storage or network here.
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';

export type TaskAttachment = {
  id: string;
  taskId: string;
  /** The object in the bucket: <owner_id>/<file_id>. Never shown. */
  filePath: string;
  /** The file's name as attached, at most 200 characters. */
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** Set by Remove, cleared by Undo. */
  removedAt: string | null;
  /** When the server deleted the file (30 days after its last live link). */
  purgedAt: string | null;
  /** S-14: the photo is read with the AI onto a new photo capture (new) or an open task (add). Insert only. */
  readMode: ReadMode | null;
  createdAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

/** How a photo is read (S-14): onto a new photo capture, or added to an open task. */
export type ReadMode = 'new' | 'add';

export function readModeOf(value: unknown): ReadMode | null {
  return value === 'new' || value === 'add' ? value : null;
}

/** The fields a new attachment row is queued with. */
export type AttachmentFields = {
  task_id: string;
  file_path: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  /** S-14: read this photo with the AI (JPEG, PNG and WebP only; the server refuses others). */
  read_mode?: ReadMode;
};

/** Most bytes one file may have (the bucket's limit). */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/** Most live attachments on one task (the server's cap). */
export const ATTACHMENTS_PER_TASK = 20;
/** Storage used from which Account warns. */
export const STORAGE_WARN_BYTES = 800 * 1024 * 1024;
/** Storage beyond which uploads are refused (the Free plan's 1 GB). */
export const STORAGE_MAX_BYTES = 1024 * 1024 * 1024;
/** Longest name kept. */
export const ATTACHMENT_NAME_MAX = 200;

/** The types the bucket takes (sync.attachment_mime_types), with the extensions they come as. */
export const ATTACHMENT_TYPES: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'application/pdf': ['pdf'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
  'text/markdown': ['md', 'markdown'],
  'application/msword': ['doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
};

/** Whether a type is one the bucket takes. */
export function isAttachmentType(mimeType: unknown): mimeType is string {
  return typeof mimeType === 'string' && Object.prototype.hasOwnProperty.call(ATTACHMENT_TYPES, mimeType);
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export const attachmentEntity: EntityDef<TaskAttachment> = {
  name: 'task_attachment',
  table: 'task_attachments',
  columns: 'id, task_id, file_path, name, mime_type, size_bytes, removed_at, purged_at, read_mode, created_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    taskId: row.task_id as string,
    filePath: row.file_path as string,
    name: (row.name as string) ?? '',
    mimeType: (row.mime_type as string) ?? '',
    sizeBytes: Number(row.size_bytes) || 0,
    removedAt: text(row.removed_at),
    purgedAt: text(row.purged_at),
    readMode: readModeOf(row.read_mode),
    createdAt: text(row.created_at),
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  // Only Remove / Undo changes a link after it is made.
  fieldToKey: { removed_at: 'removedAt' },
  create: (id, fields) => {
    const { task_id: taskId, file_path: filePath, name, mime_type: mimeType, size_bytes: sizeBytes } = fields;
    if (typeof taskId !== 'string' || typeof filePath !== 'string' || typeof name !== 'string' || !isAttachmentType(mimeType)) return null;
    if (typeof sizeBytes !== 'number' || sizeBytes < 1 || sizeBytes > ATTACHMENT_MAX_BYTES) return null;
    return {
      id,
      taskId,
      filePath,
      name: name.trim().slice(0, ATTACHMENT_NAME_MAX),
      mimeType,
      sizeBytes,
      removedAt: text(fields.removed_at),
      purgedAt: null,
      readMode: readModeOf(fields.read_mode),
      createdAt: null,
    };
  },
  // Like the server: the AI never attaches or removes files; a purged file cannot come back.
  mayApply(row, field, change) {
    if (change.source !== 'owner' || row.purgedAt !== null) return false;
    const stamp = row.fieldEditedAt[field];
    return stamp === undefined || Date.parse(change.edited_at) > Date.parse(stamp);
  },
  // Rows stored before S-14 have no read mode.
  normalise: (row) => (row.readMode === undefined ? { ...row, readMode: null } : row),
  // Small rows: keep every link whose file still exists, removed ones too (for Undo and search).
  keep: (row) => row.purgedAt === null,
  fullFetchFilters: () => ['purged_at.is.null'],
};

/** A task's attachments the owner sees: not removed, file not purged, oldest first. */
export function attachmentsOf<T extends TaskAttachment>(taskId: string, rows: readonly T[]): T[] {
  return rows
    .filter((a) => a.taskId === taskId && a.removedAt === null && a.purgedAt === null)
    .sort((a, b) => (a.createdAt ?? '\uffff').localeCompare(b.createdAt ?? '\uffff') || a.id.localeCompare(b.id));
}

/** "820 KB", "3.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** A short kind for the list ("PDF", "Photo", "Word"…), from the type. */
export function attachmentKind(mimeType: string): string {
  if (mimeType.startsWith('image/')) return 'Photo';
  if (mimeType === 'application/pdf') return 'PDF';
  if (mimeType.includes('word')) return 'Word';
  if (mimeType.includes('excel') || mimeType.includes('spreadsheet')) return 'Excel';
  if (mimeType.includes('powerpoint') || mimeType.includes('presentation')) return 'PowerPoint';
  if (mimeType === 'text/csv') return 'CSV';
  return 'Text';
}

/** The state line of a file still on its way up. */
export function queuedLabel(item: { state: 'waiting' | 'uploading' | 'failed'; error?: string }): string {
  if (item.state === 'uploading') return 'Uploading…';
  if (item.state === 'failed') return item.error ?? 'Couldn’t upload';
  return 'Waiting to upload';
}

/** Whether another file may be added to a task holding `live` attachments (plus `queued` on the way). */
export function canAddAttachment(live: number, queued: number): boolean {
  return live + queued < ATTACHMENTS_PER_TASK;
}

/** What Account says about storage: the line, and whether to warn (from 800 MB). */
export function storageSummary(usedBytes: number): { text: string; warn: boolean; full: boolean } {
  const mb = Math.round(usedBytes / (1024 * 1024));
  return {
    text: `Attachments: ${mb.toLocaleString('en')} MB of 1 GB`,
    warn: usedBytes >= STORAGE_WARN_BYTES,
    full: usedBytes >= STORAGE_MAX_BYTES,
  };
}
