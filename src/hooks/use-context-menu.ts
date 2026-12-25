import { useEffect, useRef } from 'react';
import { type HostInstance, Platform } from 'react-native';

type Listener = (e: { preventDefault: () => void }) => void;
type Node = { addEventListener?: (type: string, fn: Listener) => void; removeEventListener?: (type: string, fn: Listener) => void };

/**
 * Right-click on the web: pass the returned ref to a Pressable (or View) and `onMenu` runs
 * instead of the browser's menu. Elsewhere it does nothing (use onLongPress there).
 */
export function useContextMenu(onMenu: (() => void) | undefined) {
  const ref = useRef<HostInstance | null>(null);
  const handler = useRef(onMenu);
  useEffect(() => {
    handler.current = onMenu;
  });
  const enabled = onMenu !== undefined;
  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled) return;
    const node = ref.current as unknown as Node | null;
    if (!node?.addEventListener) return;
    const listener: Listener = (e) => {
      e.preventDefault();
      handler.current?.();
    };
    node.addEventListener('contextmenu', listener);
    return () => node.removeEventListener?.('contextmenu', listener);
  }, [enabled]);
  return ref;
}
