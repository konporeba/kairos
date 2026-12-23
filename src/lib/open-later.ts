// Opening a link that is made after a tap (S-15: an attachment's signed link). Native: open it
// when it is ready. The web version opens the tab at the tap itself (open-later.web.ts).
import * as Linking from 'expo-linking';

export type PendingOpen = { go(url: string): Promise<boolean>; cancel(): void };

/** Call in the tap handler, before any await; then `go` with the link, or `cancel`. */
export function openLater(): PendingOpen {
  return {
    async go(url) {
      try {
        await Linking.openURL(url);
        return true;
      } catch {
        return false;
      }
    },
    cancel() {},
  };
}
