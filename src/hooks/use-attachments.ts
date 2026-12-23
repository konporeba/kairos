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
import { attachmentsOf, type ReadMode } from '@/lib/attachments';
import { canReadPhoto, NOT_READABLE_MESSAGE } from '@/lib/photo-capture';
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

type Prepared = Extract<Awaited<ReturnType<typeof prepareAttachment>>, { ok: true }>;

/** Prepares a picked photo for reading (S-14): compressed as any attachment; answers why not. */
async function preparePhoto(asset: PickedAsset): Promise<Prepared | string> {
  const prepared = await prepareAttachment(asset, { compressImage, readBlob });
  if (!prepared.ok) return PREPARE_MESSAGE[prepared.reason];
  if (!canReadPhoto(prepared.mimeType)) return NOT_READABLE_MESSAGE;
  return prepared;
}

export type PhotoCaptureResult =
  | { ok: true; taskId: string; /** The task was saved, but its photo could not be attached. */ attachMessage: string | null }
  | { ok: false; message: string };

/**
 * Photo capture from the capture bar (S-14): prepares the photo (nothing is saved when that
 * fails, so the typed note stays), saves the task on the device, then queues the photo as its
 * first attachment, to be read once it reaches the server.
 */
export function usePhotoCapture() {
  const ownerId = useOwnerId();
  const queue = useMemo(() => queueFor(ownerId), [ownerId]);
  const { capturePhoto } = useTasks();
  return async function capture(asset: PickedAsset, note: string, into: Parameters<typeof capturePhoto>[1] = {}): Promise<PhotoCaptureResult> {
    const prepared = await preparePhoto(asset);
    if (typeof prepared === 'string') return { ok: false, message: prepared };
    let taskId: string;
    try {
      taskId = await capturePhoto(note, into);
    } catch {
      return { ok: false, message: "Couldn't save on this device. Your text is still here — try again." };
    }
    const added = await queue.add(taskId, prepared, { readMode: 'new' });
    return { ok: true, taskId, attachMessage: added.ok ? null : added.message };
  };
}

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
    /** "Read a photo" (S-14): attaches a photo whose reading only adds to the task; answers why not, or null. */
    async readPhoto(asset: PickedAsset, readMode: ReadMode = 'add'): Promise<string | null> {
      const prepared = await preparePhoto(asset);
      if (typeof prepared === 'string') return prepared;
      const added = await queue.add(taskId, prepared, { readMode });
      return added.ok ? null : added.message;
    },
    remove: (id: string) => setAttachmentRemoved(id, true),
    restore: (id: string) => setAttachmentRemoved(id, false),
    retry: (id: string) => queue.retry(id),
    discard: (id: string) => queue.discard(id),
  };
}
