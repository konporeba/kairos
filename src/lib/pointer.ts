// Where the owner last clicked or right-clicked (web): popovers open beside it, like
// TickTick's, instead of in the middle of the window. Captured before any handler runs.

type Point = { x: number; y: number; at: number };

let last: Point | null = null;

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  const note = (e: { clientX: number; clientY: number }) => {
    last = { x: e.clientX, y: e.clientY, at: Date.now() };
  };
  document.addEventListener('pointerdown', note, true);
  document.addEventListener('contextmenu', note, true);
}

/** The last click or right-click within `maxAgeMs`, in window coordinates, or null. */
export function lastPointer(maxAgeMs = 2000): { x: number; y: number } | null {
  return last && Date.now() - last.at <= maxAgeMs ? { x: last.x, y: last.y } : null;
}

/**
 * Where a popover of `width` × `height` goes for a click at `at` in a `vw` × `vh` window: below
 * and right of the click, flipped above or left when it would leave the window, never closer
 * than `margin` to an edge.
 */
export function popoverPosition(
  at: { x: number; y: number },
  size: { width: number; height: number },
  win: { width: number; height: number },
  margin = 8,
): { left: number; top: number } {
  const gap = 6;
  let left = at.x + gap;
  if (left + size.width > win.width - margin) left = at.x - gap - size.width;
  left = Math.min(Math.max(left, margin), Math.max(margin, win.width - size.width - margin));
  let top = at.y + gap;
  if (top + size.height > win.height - margin) top = at.y - gap - size.height;
  top = Math.min(Math.max(top, margin), Math.max(margin, win.height - size.height - margin));
  return { left, top };
}
