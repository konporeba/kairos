import { createContext, type ReactNode, use, useEffect, useMemo, useRef, useState } from 'react';
import { type HostInstance, Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';

// Drag on wide screens (S-08 phase 4): a card is lifted and dropped on a column or quadrant;
// the drop applies the same change as the card's chip. With a mouse a card lifts as soon as it
// moves; with touch (a tablet) only after a long press, so a column still scrolls under a
// finger. On phones drag is off and the chips are the only way (`enabled` false).

type Rect = { x: number; y: number; width: number; height: number };

type DragContext = {
  enabled: boolean;
  register: (id: string, ref: { current: HostInstance | null }) => () => void;
  start: () => void;
  move: (x: number, y: number) => void;
  drop: (itemId: string, x: number, y: number) => void;
  hovered: string | null;
  /** True right after a drag, so the tap that ends it does not open the card. */
  justDragged: () => boolean;
};

const Context = createContext<DragContext | null>(null);

// A fine pointer (mouse, trackpad) lifts on movement; touch needs a long press.
const finePointer = Platform.OS === 'web' && globalThis.matchMedia?.('(pointer: fine)').matches === true;
const LONG_PRESS_MS = 300;

const inside = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;

/** Holds the drop targets and calls `onDrop(itemId, targetId)` when a card lands on one. */
export function DragArea({ enabled, onDrop, children }: { enabled: boolean; onDrop: (itemId: string, targetId: string) => void; children: ReactNode }) {
  const targets = useRef(new Map<string, { current: HostInstance | null }>());
  const rects = useRef(new Map<string, Rect>());
  const lastDrag = useRef(0);
  const dropRef = useRef(onDrop);
  const [hovered, setHovered] = useState<string | null>(null);
  useEffect(() => {
    dropRef.current = onDrop;
  }, [onDrop]);

  const value = useMemo<DragContext>(() => {
    const hit = (x: number, y: number) => {
      for (const [id, r] of rects.current) if (inside(r, x, y)) return id;
      return null;
    };
    return {
      enabled,
      register(id, ref) {
        targets.current.set(id, ref);
        return () => {
          targets.current.delete(id);
          rects.current.delete(id);
        };
      },
      // Targets are measured when a drag starts (they do not move while one is held).
      start() {
        rects.current.clear();
        for (const [id, ref] of targets.current) {
          ref.current?.measureInWindow((x, y, width, height) => rects.current.set(id, { x, y, width, height }));
        }
      },
      move(x, y) {
        const id = hit(x, y);
        setHovered((prev) => (prev === id ? prev : id));
      },
      drop(itemId, x, y) {
        lastDrag.current = Date.now();
        const id = hit(x, y);
        setHovered(null);
        if (id) dropRef.current(itemId, id);
      },
      hovered,
      justDragged: () => Date.now() - lastDrag.current < 400,
    };
  }, [enabled, hovered]);

  return <Context value={value}>{children}</Context>;
}

/** A drop target: pass `ref` to its View; `over` is true while a card is held above it. */
export function useDropTarget(id: string): { ref: { current: HostInstance | null }; over: boolean } {
  const ctx = use(Context);
  const ref = useRef<HostInstance | null>(null);
  const register = ctx?.register;
  useEffect(() => register?.(id, ref), [register, id]);
  return { ref, over: ctx?.hovered === id };
}

/** Whether a drag just ended (a card's tap handler checks this before opening the task). */
export function useJustDragged(): () => boolean {
  const ctx = use(Context);
  return ctx?.justDragged ?? (() => false);
}

/** A card that can be dragged to a drop target when the area allows it. */
export function DraggableCard({ id, children, style }: { id: string; children: ReactNode; style?: ViewStyle }) {
  const ctx = use(Context);
  if (!ctx?.enabled) return <View style={style}>{children}</View>;
  return (
    <Draggable id={id} ctx={ctx} style={style}>
      {children}
    </Draggable>
  );
}

function Draggable({ id, ctx, children, style }: { id: string; ctx: DragContext; children: ReactNode; style?: ViewStyle }) {
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);
  const gesture = usePanGesture({
    runOnJS: true,
    // No spread here: the worklets Babel plugin rewrites this object and refuses one.
    minDistance: finePointer ? 6 : undefined,
    activateAfterLongPress: finePointer ? undefined : LONG_PRESS_MS,
    onActivate: () => {
      ctx.start();
      setOffset({ x: 0, y: 0 });
    },
    onUpdate: (e) => {
      setOffset({ x: e.translationX, y: e.translationY });
      ctx.move(e.absoluteX, e.absoluteY);
    },
    onDeactivate: (e) => {
      if (!e.canceled) ctx.drop(id, e.absoluteX, e.absoluteY);
    },
    onFinalize: () => setOffset(null),
  });
  return (
    <GestureDetector gesture={gesture} userSelect="none">
      <View
        style={[
          style,
          offset && styles.lifted,
          offset && { transform: [{ translateX: offset.x }, { translateY: offset.y }] },
        ]}>
        {children}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  lifted: {
    zIndex: 10,
    opacity: 0.85,
    // Above the columns while held (web: a lifted look).
    boxShadow: '0 6px 16px rgba(0,0,0,0.25)',
  },
});
