import { useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { onSignOut, useOwnerId } from '@/lib/session';
import { taskStore } from '@/lib/task-store';
import { createTaskSync, type TaskSync } from '@/lib/task-sync';
import { supabaseSyncApi } from '@/lib/task-sync-api';

// One sync engine per signed-in owner for the whole app run. It syncs on open, when the
// app returns to the foreground and when the browser comes back online; the engine itself
// syncs after every write and retries with back-off while changes are pending.
const engines = new Map<string, TaskSync>();
let triggersInstalled = false;

function syncAll() {
  for (const engine of engines.values()) void engine.sync();
}

function installTriggers() {
  if (triggersInstalled) return;
  triggersInstalled = true;
  AppState.addEventListener('change', (next) => {
    if (next === 'active') syncAll();
  });
  globalThis.window?.addEventListener?.('online', syncAll);
}

function engineFor(ownerId: string): TaskSync {
  let engine = engines.get(ownerId);
  if (!engine) {
    installTriggers();
    engine = createTaskSync({ ownerId, store: taskStore, api: supabaseSyncApi });
    engines.set(ownerId, engine);
    void engine.sync();
  }
  return engine;
}

// Signing out stops syncing; unsynced changes stay stored on the device under the owner id
// and sync after the owner signs in again.
onSignOut(() => {
  for (const engine of engines.values()) engine.stop();
  engines.clear();
});

/** Tasks (snapshot with pending changes applied), sync status and the write actions. */
export function useTasks() {
  const ownerId = useOwnerId();
  const engine = useMemo(() => engineFor(ownerId), [ownerId]);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  return {
    ...state,
    capture: engine.capture,
    update: engine.update,
    complete: engine.complete,
    remove: engine.remove,
    restore: engine.restore,
    retry: engine.retry,
    discard: engine.discard,
  };
}

/** Number of this owner's changes still waiting to sync (for the sign-out warning). */
export function hasPending(ownerId: string): Promise<number> {
  return taskStore.hasPending(ownerId);
}
