/**
 * Small in-app signals between the command palette, keyboard shortcuts and the screens:
 * open the palette, and put text into (and focus) the capture bar of the screen in front.
 */

type CaptureListener = (text: string | null) => void;

const paletteListeners = new Set<() => void>();
const captureListeners: CaptureListener[] = [];
// A request made while no capture bar was focused (e.g. from Account): the next one to appear takes it.
let pendingCapture: { text: string | null } | null = null;

/** Opens the command palette (web; a no-op where none is mounted). */
export function openPalette() {
  for (const fn of paletteListeners) fn();
}

export function subscribePalette(fn: () => void): () => void {
  paletteListeners.add(fn);
  return () => paletteListeners.delete(fn);
}

/**
 * Focuses the capture bar in front, optionally filled with text. Returns false when no capture
 * bar is showing; the request is then kept for the next one that appears.
 */
export function requestCapture(text: string | null = null): boolean {
  const top = captureListeners[captureListeners.length - 1];
  if (top) {
    top(text);
    return true;
  }
  pendingCapture = { text };
  return false;
}

/** A capture bar that is in front listens here; the last to subscribe is the one used. */
export function subscribeCapture(fn: CaptureListener): () => void {
  captureListeners.push(fn);
  if (pendingCapture) {
    const { text } = pendingCapture;
    pendingCapture = null;
    fn(text);
  }
  return () => {
    const i = captureListeners.lastIndexOf(fn);
    if (i >= 0) captureListeners.splice(i, 1);
  };
}

/** Whether a key press happened while typing in a field (shortcuts stay out of the way then). */
export function typingIn(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
}
