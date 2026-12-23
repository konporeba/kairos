// Web: Safari (and the Home Screen app) block a new tab opened after an await, so the tab is
// opened at the tap and sent to the link once it is ready (S-15: an attachment's signed link).
import type { PendingOpen } from '@/lib/open-later';

export type { PendingOpen } from '@/lib/open-later';

/** Call in the tap handler, before any await; then `go` with the link, or `cancel`. */
export function openLater(): PendingOpen {
  const tab = globalThis.window?.open('', '_blank');
  return {
    async go(url) {
      if (tab && !tab.closed) {
        tab.opener = null;
        tab.location.href = url;
        return true;
      }
      // The browser refused the blank tab: try a direct open (may be blocked too).
      return globalThis.window?.open(url, '_blank', 'noopener') != null;
    },
    cancel() {
      tab?.close();
    },
  };
}
