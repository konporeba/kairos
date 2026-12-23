import type { AttachmentFields } from '@/lib/attachments';
import type { PreparedAttachment } from '@/lib/attachment-prepare';
import {
  createAttachmentQueue,
  OFFLINE_MESSAGE,
  type QueuedAttachment,
  type QueueDeps,
  type QueueStore,
  STORAGE_FULL_MESSAGE,
  type UploadResult,
  uploadFailure,
} from '@/lib/attachment-queue-core';

const OWNER = '15200000-0000-4000-8000-000000000001';
const prepared = (sizeBytes = 1000): PreparedAttachment => ({
  ok: true, blob: new Blob([new Uint8Array(sizeBytes)]), name: 'Faktura.pdf', mimeType: 'application/pdf', sizeBytes,
});

function memoryStore(): QueueStore & { saved: QueuedAttachment[]; blobs: Map<string, Blob> } {
  const blobs = new Map<string, Blob>();
  const store = {
    saved: [] as QueuedAttachment[],
    blobs,
    load: async () => store.saved,
    save: async (items: QueuedAttachment[]) => void (store.saved = items),
    getBlob: async (id: string) => blobs.get(id),
    putBlob: async (id: string, blob: Blob) => void blobs.set(id, blob),
    delBlob: async (id: string) => void blobs.delete(id),
  };
  return store;
}

function setup({ store = memoryStore() as ReturnType<typeof memoryStore> | null, used = 0 as number | null } = {}) {
  let n = 0;
  const uploads: string[] = [];
  const rows: { fields: AttachmentFields; id: string }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const results: UploadResult[] = [];
  let usedNow = used;
  const deps: QueueDeps = {
    ownerId: OWNER,
    newId: () => `f${++n}`,
    store,
    upload: async (path) => {
      uploads.push(path);
      return results.shift() ?? { ok: true };
    },
    storageUsed: async () => usedNow,
    addRow: async (fields, id) => void rows.push({ fields, id }),
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => undefined,
  };
  const queue = createAttachmentQueue(deps);
  return {
    queue, store, uploads, rows, timers, results,
    setUsed: (v: number | null) => void (usedNow = v),
    /** Runs the pending timers once, and lets their uploads settle. */
    async tick() {
      const due = timers.splice(0);
      for (const t of due) t.fn();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe('attachment queue', () => {
  it('online: uploads into the owner\'s folder, then queues the row, and forgets the file', async () => {
    const { queue, uploads, rows, store } = setup();
    expect(await queue.add('t1', prepared(2000))).toEqual({ ok: true, id: 'f1' });
    expect(uploads).toEqual([`${OWNER}/f1`]);
    expect(rows).toEqual([{ id: 'f1', fields: { task_id: 't1', file_path: `${OWNER}/f1`, name: 'Faktura.pdf', mime_type: 'application/pdf', size_bytes: 2000 } }]);
    expect(queue.getItems()).toEqual([]);
    expect(store!.blobs.size).toBe(0);
  });

  it('offline: the file waits on the device, and uploads (then the row) when back online', async () => {
    const s = setup({ used: null });
    expect(await s.queue.add('t1', prepared())).toEqual({ ok: true, id: 'f1' });
    expect(s.queue.getItems()).toEqual([expect.objectContaining({ id: 'f1', taskId: 't1', state: 'waiting' })]);
    expect(s.uploads).toEqual([]);
    expect(s.rows).toEqual([]);
    expect(s.store!.saved).toHaveLength(1);
    expect(s.timers.map((t) => t.ms)).toEqual([5_000]);

    s.setUsed(0);
    await s.queue.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.uploads).toEqual([`${OWNER}/f1`]);
    expect(s.rows.map((r) => r.id)).toEqual(['f1']);
    expect(s.queue.getItems()).toEqual([]);
  });

  it('a busy server (5xx, 402) keeps it waiting with back-off', async () => {
    const s = setup();
    s.results.push({ ok: false, retryable: true, message: 'busy' }, { ok: false, retryable: true, message: 'busy' });
    await s.queue.add('t1', prepared());
    expect(s.queue.getItems()[0].state).toBe('waiting');
    await s.tick();
    expect(s.timers.map((t) => t.ms)).toEqual([30_000]);
    await s.tick();
    expect(s.rows.map((r) => r.id)).toEqual(['f1']);
  });

  it('a refusal (4xx) marks it failed; Retry tries again, Remove drops it', async () => {
    const s = setup();
    s.results.push({ ok: false, retryable: false, message: 'The server refused the file.' });
    await s.queue.add('t1', prepared());
    expect(s.queue.getItems()).toEqual([expect.objectContaining({ state: 'failed', error: 'The server refused the file.' })]);
    expect(s.rows).toEqual([]);
    expect(await s.queue.retry('f1')).toBeNull();
    expect(s.rows.map((r) => r.id)).toEqual(['f1']);

    s.results.push({ ok: false, retryable: false, message: 'no' });
    await s.queue.add('t1', prepared());
    await s.queue.discard('f2');
    expect(s.queue.getItems()).toEqual([]);
    expect(s.store!.blobs.size).toBe(0);
  });

  it('refuses a file that would take storage past 1 GB, before uploading', async () => {
    const s = setup({ used: 1024 * 1024 * 1024 - 500 });
    expect(await s.queue.add('t1', prepared(1000))).toEqual({ ok: false, message: STORAGE_FULL_MESSAGE });
    expect(s.uploads).toEqual([]);
    expect(s.queue.getItems()).toEqual([]);
    expect(await s.queue.add('t1', prepared(400))).toMatchObject({ ok: true });
  });

  it('picks up files left waiting (or cut short) when the app opens again', async () => {
    const store = memoryStore();
    store.saved = [{ id: 'old', taskId: 't1', name: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, state: 'uploading' }];
    store.blobs.set('old', new Blob(['x']));
    const s = setup({ store });
    await s.queue.ready;
    expect(s.queue.getItems()[0].state).toBe('waiting');
    await s.queue.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.rows.map((r) => r.id)).toEqual(['old']);
  });

  it('without a device store (native), an offline add is refused, never queued', async () => {
    const s = setup({ store: null, used: null });
    expect(await s.queue.add('t1', prepared())).toEqual({ ok: false, message: OFFLINE_MESSAGE });
    expect(s.queue.getItems()).toEqual([]);
    expect(s.timers).toEqual([]);
  });
});

describe('uploadFailure', () => {
  it('retries later when offline, busy or out of quota; refuses other 4xx; takes a duplicate as done', () => {
    expect(uploadFailure(new TypeError('Failed to fetch'))).toMatchObject({ ok: false, retryable: true });
    expect(uploadFailure({ statusCode: '503', message: 'down' })).toMatchObject({ retryable: true });
    expect(uploadFailure({ status: 402, message: 'quota' })).toMatchObject({ retryable: true });
    expect(uploadFailure({ status: 400, message: 'bad' })).toMatchObject({ retryable: false });
    expect(uploadFailure({ statusCode: '413', message: 'too big' })).toMatchObject({ retryable: false, message: expect.stringContaining('10 MB') });
    expect(uploadFailure({ status: 409, message: 'The resource already exists' })).toEqual({ ok: true });
  });
});

describe('photos to read (S-14)', () => {
  const photo = (): PreparedAttachment => ({ ok: true, blob: new Blob([new Uint8Array(10)]), name: 'letter.jpg', mimeType: 'image/jpeg', sizeBytes: 10 });

  it('passes the read mode on to the row', async () => {
    const { queue, rows } = setup();
    await queue.add('t1', photo(), { readMode: 'new' });
    await queue.add('t1', prepared());
    expect(rows.map((r) => r.fields.read_mode)).toEqual(['new', undefined]);
    expect('read_mode' in rows[1].fields).toBe(false);
  });

  it('keeps the read mode of a waiting photo across a reload', async () => {
    const first = setup({ used: null });
    await first.queue.add('t1', photo(), { readMode: 'add' });
    await new Promise((r) => setTimeout(r, 0));
    expect(first.store?.saved).toEqual([expect.objectContaining({ id: 'f1', readMode: 'add' })]);
    expect(first.rows).toEqual([]);

    // The app reopens online: a new queue over the same device store.
    const again = setup({ store: first.store });
    await again.queue.ready;
    expect(again.queue.getItems()).toEqual([expect.objectContaining({ id: 'f1', readMode: 'add' })]);
    await again.queue.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(again.rows).toEqual([{ id: 'f1', fields: expect.objectContaining({ task_id: 't1', read_mode: 'add' }) }]);
  });
});
