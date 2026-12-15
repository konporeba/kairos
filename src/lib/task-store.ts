// Native task store: expo-sqlite's key-value store (the expo-sqlite plugin is already in
// app.json). Typechecked now; exercised with the deferred native build.
import Storage from 'expo-sqlite/kv-store';

import { createTaskStore } from '@/lib/task-store-core';

export type { StoredState, TaskStore } from '@/lib/task-store-core';

export const taskStore = createTaskStore({
  get: async (key) => {
    const raw = await Storage.getItemAsync(key);
    return raw === null ? undefined : JSON.parse(raw);
  },
  set: (key, value) => Storage.setItemAsync(key, JSON.stringify(value)),
  // expo-sqlite runs an update function inside one transaction.
  update: (key, fn) =>
    Storage.setItemAsync(key, (prev) => JSON.stringify(fn(prev === null ? undefined : JSON.parse(prev)))),
});
