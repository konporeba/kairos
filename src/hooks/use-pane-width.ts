import { useCallback, useEffect, useRef, useState } from 'react';
import { type HostInstance, Platform } from 'react-native';

import { readPref, writePref } from '@/lib/device-prefs';

type PointerLike = { clientX: number; preventDefault: () => void };
type Node = { addEventListener?: (type: string, fn: (e: PointerLike) => void) => void; removeEventListener?: (type: string, fn: (e: PointerLike) => void) => void };

/** A width kept between `min` and `max` (a narrow window lowers `max` below `min`: `min` wins). */
export function clampWidth(width: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(width, Math.max(min, max))));
}

/**
 * A side pane's width the owner drags on the web, kept on this device (`key`). Pass the returned
 * `handle` (a callback ref) to the pane's edge, which may mount later than the screen (a pane
 * shown only while a task is open); dragging it left widens a pane on the right (`side: 'right'`).
 */
export function usePaneWidth(key: string, initial: number, min: number, max: number, side: 'left' | 'right' = 'right') {
  const [width, setWidth] = useState(() => {
    const saved = Number(readPref(key));
    return Number.isFinite(saved) && saved > 0 ? saved : initial;
  });
  const bounds = useRef({ min, max, width });
  useEffect(() => {
    bounds.current = { min, max, width };
  });
  const handle = useCallback(
    (instance: HostInstance | null) => {
      if (Platform.OS !== 'web' || !instance) return;
      const node = instance as unknown as Node;
      const win = globalThis as unknown as Node;
      if (!node.addEventListener || !win.addEventListener) return;
      let from: { x: number; width: number } | null = null;
      let last = 0;
      const move = (e: PointerLike) => {
        if (!from) return;
        e.preventDefault();
        const delta = side === 'right' ? from.x - e.clientX : e.clientX - from.x;
        last = clampWidth(from.width + delta, bounds.current.min, bounds.current.max);
        setWidth(last);
      };
      const up = () => {
        if (!from) return;
        from = null;
        if (last) writePref(key, String(last));
        win.removeEventListener?.('pointermove', move);
        win.removeEventListener?.('pointerup', up);
      };
      const down = (e: PointerLike) => {
        e.preventDefault();
        from = { x: e.clientX, width: clampWidth(bounds.current.width, bounds.current.min, bounds.current.max) };
        last = 0;
        win.addEventListener?.('pointermove', move);
        win.addEventListener?.('pointerup', up);
      };
      node.addEventListener('pointerdown', down);
      // React 19: the ref's cleanup runs when the edge unmounts.
      return () => {
        node.removeEventListener?.('pointerdown', down);
        up();
      };
    },
    [key, side],
  );
  return { width: clampWidth(width, min, max), handle };
}
