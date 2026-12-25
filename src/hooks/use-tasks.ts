import { useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import type { AiChange } from '@/lib/ai-changes';
import { onSignOut, useOwnerId } from '@/lib/session';
import { localStore } from '@/lib/local-store';
import { supabaseSyncApi } from '@/lib/sync-api';
import { createSyncEngine, type SyncEngine } from '@/lib/sync-engine';
import { type PendingTask, subtasksOf } from '@/lib/tasks';

// One sync engine per signed-in owner for the whole app run. It syncs on open, when the
// app returns to the foreground and when the browser comes back online; the engine itself
// syncs after every write and retries with back-off while changes are pending.
const engines = new Map<string, SyncEngine>();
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

export function engineFor(ownerId: string): SyncEngine {
  let engine = engines.get(ownerId);
  if (!engine) {
    installTriggers();
    engine = createSyncEngine({ ownerId, store: localStore, api: supabaseSyncApi });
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

type TaskIndex = { taskById: Map<string, PendingTask>; subtasks: (parentId: string) => PendingTask[] };

// Lookups built once per state change (the tasks array is replaced on every change), not per row.
const indexes = new WeakMap<PendingTask[], TaskIndex>();

function indexOf(tasks: PendingTask[]): TaskIndex {
  let index = indexes.get(tasks);
  if (!index) {
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const children = new Map<string, PendingTask[]>();
    for (const t of tasks) {
      if (t.parentId == null || t.parentId === t.id || t.deletedAt) continue;
      const list = children.get(t.parentId);
      if (list) list.push(t);
      else children.set(t.parentId, [t]);
    }
    const subtasks = (parentId: string) => subtasksOf(parentId, children.get(parentId) ?? []);
    index = { taskById, subtasks };
    indexes.set(tasks, index);
  }
  return index;
}

// Tasks with an open AI suggestion, built once per log change (for the rows' "AI suggests" mark).
const suggested = new WeakMap<AiChange[], Set<string>>();

function suggestedIdsOf(changes: AiChange[]): Set<string> {
  let ids = suggested.get(changes);
  if (!ids) {
    ids = new Set(changes.filter((c) => c.kind === 'suggested' && c.status === 'active').map((c) => c.rowId));
    suggested.set(changes, ids);
  }
  return ids;
}

/** Tasks, folders and lists (stored rows with pending changes applied), sync status and the write actions. */
export function useTasks() {
  const ownerId = useOwnerId();
  const engine = useMemo(() => engineFor(ownerId), [ownerId]);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  return {
    ...state,
    ...indexOf(state.tasks),
    capture: engine.capture,
    capturePhoto: engine.capturePhoto,
    update: engine.update,
    complete: engine.complete,
    remove: engine.remove,
    restore: engine.restore,
    createFolder: engine.createFolder,
    renameFolder: engine.renameFolder,
    removeFolder: engine.removeFolder,
    restoreFolder: engine.restoreFolder,
    createList: engine.createList,
    updateList: engine.updateList,
    removeList: engine.removeList,
    restoreList: engine.restoreList,
    createTag: engine.createTag,
    updateTag: engine.updateTag,
    removeTag: engine.removeTag,
    restoreTag: engine.restoreTag,
    importRows: engine.importRows,
    createProject: engine.createProject,
    updateProject: engine.updateProject,
    completeProject: engine.completeProject,
    undoCompleteProject: engine.undoCompleteProject,
    reopenProject: engine.reopenProject,
    removeProject: engine.removeProject,
    restoreProject: engine.restoreProject,
    linkTasks: engine.linkTasks,
    createGoal: engine.createGoal,
    updateGoal: engine.updateGoal,
    completeGoal: engine.completeGoal,
    reopenGoal: engine.reopenGoal,
    removeGoal: engine.removeGoal,
    restoreGoal: engine.restoreGoal,
    setHours: engine.setHours,
    addMeeting: engine.addMeeting,
    updateMeeting: engine.updateMeeting,
    removeMeeting: engine.removeMeeting,
    restoreMeeting: engine.restoreMeeting,
    /** The meetings right now (for work that awaited, e.g. reading a screenshot). */
    currentMeetings: () => engine.getState().meetings,
    /** A task as it is right now (for an Undo that runs after the screen changed or closed). */
    currentTask: (id: string) => engine.getState().tasks.find((t) => t.id === id),
    /** The AI change log right now (for an Undo that runs after a sync, e.g. a saved breakdown). */
    currentAiChanges: () => engine.getState().aiChanges,
    saveDayPlan: engine.saveDayPlan,
    pasteNote: engine.pasteNote,
    addMeetingTasks: engine.addMeetingTasks,
    startTimer: engine.startTimer,
    stopTimer: engine.stopTimer,
    logTime: engine.logTime,
    shareReadyBy: engine.shareReadyBy,
    withdrawShare: engine.withdrawShare,
    addAttachment: engine.addAttachment,
    setAttachmentRemoved: engine.setAttachmentRemoved,
    saveWeekPlan: engine.saveWeekPlan,
    saveWeeklyReview: engine.saveWeeklyReview,
    createHabit: engine.createHabit,
    updateHabit: engine.updateHabit,
    setHabitSchedule: engine.setHabitSchedule,
    setHabitArchived: engine.setHabitArchived,
    setHabitDeleted: engine.setHabitDeleted,
    setHabitCount: engine.setHabitCount,
    /** Sync now (e.g. to pull rows the server just wrote). */
    sync: engine.sync,
    retry: engine.retry,
    discard: engine.discard,
    undoAi: engine.undoAi,
    acceptSuggestion: engine.acceptSuggestion,
    deleteSuggestedTask: engine.deleteSuggestedTask,
    dismissSuggestion: engine.dismissSuggestion,
    dismissSuggestionsFor: engine.dismissSuggestionsFor,
    sortWithAi: engine.sortWithAi,
    suggestedTaskIds: suggestedIdsOf(state.aiChanges),
  };
}

/** Number of this owner's changes still waiting to sync (for the sign-out warning). */
export function hasPending(ownerId: string): Promise<number> {
  return localStore.hasPending(ownerId);
}
