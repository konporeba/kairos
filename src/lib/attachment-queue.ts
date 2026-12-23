// Native (deferred): no device store for waiting files yet, so an attachment that can't upload
// right away is refused with a message instead of queued (S-15). The web keeps them in IndexedDB
// (attachment-queue.web.ts).
import type { QueueStore } from '@/lib/attachment-queue-core';

export function deviceQueueStore(_ownerId: string): QueueStore | null {
  return null;
}
