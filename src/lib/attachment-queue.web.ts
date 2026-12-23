// Web: files waiting to upload (S-15) are kept in IndexedDB (idb-keyval), apart from the sync
// store, so a photo added offline survives a reload or the app closing. A Safari tab and the Home
// Screen app have separate storage, so each keeps its own waiting files.
import { createStore, del, get, set } from 'idb-keyval';

import type { QueuedAttachment, QueueStore } from '@/lib/attachment-queue-core';

let idb: ReturnType<typeof createStore> | null = null;
const db = () => (idb ??= createStore('kairos-attachments', 'files'));

export function deviceQueueStore(ownerId: string): QueueStore | null {
  const itemsKey = `items:${ownerId}`;
  return {
    load: async () => ((await get(itemsKey, db())) as QueuedAttachment[] | undefined) ?? [],
    save: (items) => set(itemsKey, items, db()),
    getBlob: (id) => get(`blob:${id}`, db()),
    putBlob: (id, blob) => set(`blob:${id}`, blob, db()),
    delBlob: (id) => del(`blob:${id}`, db()),
  };
}
