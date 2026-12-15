// Web sync store: IndexedDB via idb-keyval, which survives reloads and holds far more than
// localStorage. Asks the browser once to keep it from eviction. A Safari tab and the Home
// Screen app have separate storage, so each keeps its own queue.
import { createStore, del, get, set, update } from 'idb-keyval';

import { createLocalStore } from '@/lib/local-store-core';

export type { LocalStore, StoredState } from '@/lib/local-store-core';

let idb: ReturnType<typeof createStore> | null = null;
let persistRequested = false;

function db() {
  if (!idb) idb = createStore('kairos', 'tasks');
  if (!persistRequested) {
    persistRequested = true;
    void globalThis.navigator?.storage?.persist?.().catch(() => false);
  }
  return idb;
}

export const localStore = createLocalStore({
  get: (key) => get(key, db()),
  set: (key, value) => set(key, value, db()),
  // One readwrite transaction: another tab's write can't slip between the read and the write.
  update: (key, fn) => update(key, fn, db()),
  del: (key) => del(key, db()),
});
