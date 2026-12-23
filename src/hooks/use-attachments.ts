// A task's attachments for the task screen (S-15): its synced files and the ones still on their
// way up, plus the actions. One upload queue per signed-in owner for the whole app run; it
// uploads waiting files on open, when the app returns to the foreground and when the browser
// comes back online.
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { engineFor, useTasks } from '@/hooks/use-tasks';
import { fetchStorageUsed, uploadFile } from '@/lib/attachment-api';
import { type PickedAsset, PREPARE_MESSAGE, prepareAttachment } from '@/lib/attachment-prepare';
import { deviceQueueStore } from '@/lib/attachment-queue';
import { type AttachmentQueue, createAttachmentQueue, type QueuedAttachment } from '@/lib/attachment-queue-core';
import { attachmentsOf } from '@/lib/attachments';
import { onSignOut, useOwnerId } from '@/lib/session';
import { randomUuid } from '@/lib/uuid';

const queues = new Map<string, AttachmentQueue>();
let triggersInstalled = false;

function flushAll() {
  for (const queue of queues.values()) void queue.flush();
}

function queueFor(ownerId: string): AttachmentQueue {
  let queue = queues.get(ownerId);
  if (!queue) {
    if (!triggersInstalled) {
      triggersInstalled = true;
      AppState.addEventListener('change', (next) => {
        if (next === 'active') flushAll();
      });
      globalThis.window?.addEventListener?.('online', flushAll);
    }
    const engine = engineFor(ownerId);
    queue = createAttachmentQueue({
      ownerId,
      newId: () => randomUuid(),
      store: deviceQueueStore(ownerId),
      upload: uploadFile,
      storageUsed: fetchStorageUsed,
      addRow: (fields, id) => engine.addAttachment(fields, id),
    });
    queues.set(ownerId, queue);
    void queue.flush();
  }
  return queue;
}

onSignOut(() => queues.clear());

/** A photo resized to its long side and saved as JPEG (expo-image-manipulator, SDK 58). */
async function compressImage(asset: PickedAsset, longSide: number, quality: number): Promise<string> {
  const context = ImageManipulator.manipulate(asset.uri);
  let width = asset.width ?? 0;
  let height = asset.height ?? 0;
  if (!width || !height) {
    // The picker did not say: read the size from the image itself.
    const probe = await context.renderAsync();
    width = probe.width;
    height = probe.height;
  }
  if (Math.max(width, height) > longSide) context.resize(width >= height ? { width: longSide } : { height: longSide });
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: quality });
  return saved.uri;
}

async function readBlob(uri: string): Promise<Blob> {
  const response = await fetch(uri);
  if (!response.ok && response.status !== 0) throw new Error(`read ${response.status}`);
  return response.blob();
}

const EMPTY: QueuedAttachment[] = [];

export function useAttachments(taskId: string) {
  const ownerId = useOwnerId();
  const queue = useMemo(() => queueFor(ownerId), [ownerId]);
  const queued = useSyncExternalStore(queue.subscribe, queue.getItems, queue.getItems);
  const { attachments: rows, setAttachmentRemoved } = useTasks();
  const attachments = useMemo(() => attachmentsOf(taskId, rows), [taskId, rows]);
  const waiting = useMemo(() => {
    const mine = queued.filter((q) => q.taskId === taskId);
    return mine.length ? mine : EMPTY;
  }, [queued, taskId]);

  return {
    attachments,
    queued: waiting,
    /** Prepares and attaches a picked file; answers why not, or null. */
    async attach(asset: PickedAsset): Promise<string | null> {
      const prepared = await prepareAttachment(asset, { compressImage, readBlob });
      if (!prepared.ok) return PREPARE_MESSAGE[prepared.reason];
      const added = await queue.add(taskId, prepared);
      return added.ok ? null : added.message;
    },
    remove: (id: string) => setAttachmentRemoved(id, true),
    restore: (id: string) => setAttachmentRemoved(id, false),
    retry: (id: string) => queue.retry(id),
    discard: (id: string) => queue.discard(id),
  };
}
