// The attachment upload queue (S-15). Upload, then row: a file is uploaded to
// attachments/<owner_id>/<file_id> first, and only then is its task_attachments row queued in the
// sync outbox, so no device ever sees a row whose file is missing. When the upload can't happen now
// (offline, the server busy or out of quota), the file waits on the device (web: IndexedDB) and is
// retried on reconnect, on app open and with back-off. A refusal (4xx) marks it failed, with Retry
// and Remove. Before each upload, files that would take storage past 1 GB are refused.
// Storage and network are passed in: this module is unit-tested without either.
import { type AttachmentFields, type ReadMode, STORAGE_MAX_BYTES } from '@/lib/attachments';
import type { PreparedAttachment } from '@/lib/attachment-prepare';

export type QueueState = 'waiting' | 'uploading' | 'failed';

/** A file on its way to the server, as the task screen lists it. */
export type QueuedAttachment = {
  id: string;
  taskId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  state: QueueState;
  /** Why it failed (state 'failed'), for the owner. */
  error?: string;
  /** S-14: the photo is read with the AI once its row is on the server. Kept across reloads. */
  readMode?: ReadMode;
};

export type UploadResult = { ok: true } | { ok: false; retryable: boolean; message: string };

export type QueueStore = {
  load(): Promise<QueuedAttachment[]>;
  save(items: QueuedAttachment[]): Promise<void>;
  getBlob(id: string): Promise<Blob | undefined>;
  putBlob(id: string, blob: Blob): Promise<void>;
  delBlob(id: string): Promise<void>;
};

export type QueueDeps = {
  ownerId: string;
  newId(): string;
  /** Where queued files are kept; null = nowhere (native for now): a file that can't upload now is refused. */
  store: QueueStore | null;
  upload(path: string, blob: Blob, contentType: string): Promise<UploadResult>;
  /** Bytes the owner's files take; null when it can't be read now (offline). */
  storageUsed(): Promise<number | null>;
  /** Queues the row in the sync outbox (the engine's addAttachment). */
  addRow(fields: AttachmentFields, id: string): Promise<unknown>;
  /** Timers, replaceable in tests. */
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
};

export type AddResult = { ok: true; id: string } | { ok: false; message: string };

/** Back-off between retries of a waiting file: 5 s, 30 s, 2 min, then every 2 min (as the sync engine). */
export const UPLOAD_RETRY_MS = [5_000, 30_000, 120_000];

export const STORAGE_FULL_MESSAGE = 'Attachments would use more than 1 GB. Remove some, and the space comes back 30 days later.';
export const OFFLINE_MESSAGE = 'Attaching files needs a connection here. Try again when you’re online.';

export function createAttachmentQueue(deps: QueueDeps) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let items: QueuedAttachment[] = [];
  /** Blobs of files not persisted (no store), by id. */
  const memory = new Map<string, Blob>();
  const attempts = new Map<string, number>();
  const timers = new Map<string, unknown>();
  const running = new Set<string>();
  const listeners = new Set<() => void>();
  let saving: Promise<void> = Promise.resolve();

  const ready = (async () => {
    if (!deps.store) return;
    try {
      // An upload cut short (the app closed) is waiting again.
      items = (await deps.store.load()).map((i) => (i.state === 'uploading' ? { ...i, state: 'waiting' as const } : i));
    } catch {
      items = [];
    }
    emit();
  })();

  function emit() {
    for (const l of listeners) l();
  }

  function set(id: string, patch: Partial<QueuedAttachment> | null) {
    items = patch === null ? items.filter((i) => i.id !== id) : items.map((i) => (i.id === id ? { ...i, ...patch } : i));
    if (patch === null || patch.state !== undefined) {
      const snapshot = items;
      saving = saving.then(() => deps.store?.save(snapshot)).catch(() => undefined);
    }
    emit();
  }

  async function blobOf(id: string): Promise<Blob | undefined> {
    return memory.get(id) ?? (await deps.store?.getBlob(id).catch(() => undefined));
  }

  async function forget(id: string) {
    const timer = timers.get(id);
    if (timer !== undefined) clearTimer(timer);
    timers.delete(id);
    attempts.delete(id);
    memory.delete(id);
    set(id, null);
    await saving;
    await deps.store?.delBlob(id).catch(() => undefined);
  }

  function later(id: string) {
    const n = attempts.get(id) ?? 0;
    attempts.set(id, n + 1);
    const timer = timers.get(id);
    if (timer !== undefined) clearTimer(timer);
    timers.set(id, setTimer(() => {
      timers.delete(id);
      void process(id);
    }, UPLOAD_RETRY_MS[Math.min(n, UPLOAD_RETRY_MS.length - 1)]));
  }

  /** Tries one file: storage check, upload, then the row. Answers the failure message, if any. */
  async function process(id: string): Promise<string | null> {
    const item = items.find((i) => i.id === id);
    if (!item || item.state === 'failed' || running.has(id)) return null;
    running.add(id);
    try {
      set(id, { state: 'uploading', error: undefined });
      const blob = await blobOf(id);
      if (!blob) {
        set(id, { state: 'failed', error: 'The file is no longer on this device. Remove it and attach it again.' });
        return 'missing';
      }
      const used = await deps.storageUsed();
      if (used === null) return wait(id, OFFLINE_MESSAGE);
      if (used + item.sizeBytes > STORAGE_MAX_BYTES) {
        set(id, { state: 'failed', error: STORAGE_FULL_MESSAGE });
        return STORAGE_FULL_MESSAGE;
      }
      const path = `${deps.ownerId}/${id}`;
      const uploaded = await deps.upload(path, blob, item.mimeType);
      if (!uploaded.ok) {
        if (uploaded.retryable) return wait(id, uploaded.message);
        set(id, { state: 'failed', error: uploaded.message });
        return uploaded.message;
      }
      await deps.addRow(
        {
          task_id: item.taskId,
          file_path: path,
          name: item.name,
          mime_type: item.mimeType,
          size_bytes: item.sizeBytes,
          ...(item.readMode ? { read_mode: item.readMode } : {}),
        },
        id,
      );
      await forget(id);
      return null;
    } catch {
      return wait(id, OFFLINE_MESSAGE);
    } finally {
      running.delete(id);
    }
  }

  /** Can't upload now: waits and retries when there is somewhere to keep it; otherwise refused. */
  function wait(id: string, message: string): string {
    if (!deps.store) {
      set(id, { state: 'failed', error: message });
      return message;
    }
    set(id, { state: 'waiting' });
    later(id);
    return message;
  }

  return {
    ready,
    getItems: () => items,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Attaches a prepared file to a task: uploaded now when it can be, else kept on the device to
     * upload later (web). Without a device store (native) a file that can't upload now is refused.
     * With `readMode` (S-14) the photo is read with the AI once its row reaches the server.
     */
    async add(taskId: string, prepared: PreparedAttachment, { readMode }: { readMode?: ReadMode } = {}): Promise<AddResult> {
      await ready;
      const id = deps.newId();
      const item: QueuedAttachment = {
        id,
        taskId,
        name: prepared.name,
        mimeType: prepared.mimeType,
        sizeBytes: prepared.sizeBytes,
        state: 'waiting',
        ...(readMode ? { readMode } : {}),
      };
      if (deps.store) {
        try {
          await deps.store.putBlob(id, prepared.blob);
        } catch {
          return { ok: false, message: 'Couldn’t keep the file on this device. Try again.' };
        }
      } else {
        memory.set(id, prepared.blob);
      }
      items = [...items, item];
      set(id, { state: 'waiting' });
      const failed = await process(id);
      if (!deps.store && failed) {
        await forget(id);
        return { ok: false, message: failed === OFFLINE_MESSAGE ? OFFLINE_MESSAGE : failed };
      }
      if (failed === STORAGE_FULL_MESSAGE) {
        await forget(id);
        return { ok: false, message: STORAGE_FULL_MESSAGE };
      }
      return { ok: true, id };
    },
    /** Uploads every waiting file now (on reconnect and on app open). */
    async flush() {
      await ready;
      for (const item of items) if (item.state === 'waiting') void process(item.id);
    },
    /** Retry on a failed file. */
    async retry(id: string) {
      await ready;
      attempts.delete(id);
      set(id, { state: 'waiting', error: undefined });
      return process(id);
    },
    /** Remove on a file not uploaded yet: it is dropped from the device. */
    discard: (id: string) => forget(id),
  };
}

export type AttachmentQueue = ReturnType<typeof createAttachmentQueue>;

/** Sorts an upload error into retry-later (offline, busy, out of quota) or refused (other 4xx). */
export function uploadFailure(error: unknown): UploadResult {
  const e = (error ?? {}) as { status?: unknown; statusCode?: unknown; message?: unknown };
  const status = Number(e.status ?? e.statusCode);
  const message = typeof e.message === 'string' ? e.message : 'Upload failed';
  // Already there: an earlier upload of this file got through before the app closed.
  if (status === 409 || /already exists|duplicate/i.test(message)) return { ok: true };
  if (!Number.isFinite(status) || status === 0 || status === 402 || status === 408 || status === 429 || status >= 500) {
    return { ok: false, retryable: true, message };
  }
  if (status === 413) return { ok: false, retryable: false, message: 'That file is over 10 MB, the most one attachment can be.' };
  if (status === 415) return { ok: false, retryable: false, message: 'That kind of file can’t be attached.' };
  return { ok: false, retryable: false, message: 'The server refused the file.' };
}
