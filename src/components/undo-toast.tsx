import { useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

export type ToastAction = { label: string; run: () => void };
type UndoOffer = { key: number; message: string; actions: ToastAction[] };

const UNDO_MS = 5_000;
/** A question stays a little longer than a plain Undo. */
const ASK_MS = 8_000;
/** Quick picks ("How long did this take?") need time to read. */
export const PICK_MS = 15_000;
/** Characters on the buttons beyond which a phone has no room left beside them for the message. */
const LONG_LABELS = 24;

// One offer at a time for the whole app, so every screen shows the same toast.
let offer: UndoOffer | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let nextKey = 0;
const listeners = new Set<() => void>();

function set(next: UndoOffer | null) {
  offer = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function show(message: string, actions: ToastAction[], ms: number) {
  if (timer) clearTimeout(timer);
  const key = ++nextKey;
  set({ key, message, actions });
  timer = setTimeout(() => {
    if (offer?.key === key) set(null);
  }, ms);
}

/** Shows "message — Undo" for 5 s; a newer offer replaces the older one. */
export function showUndo(message: string, undo: () => void) {
  show(message, [{ label: 'Undo', run: undo }], UNDO_MS);
}

/** Shows a message with its own buttons (e.g. "Complete all", "Undo"), for 8 s unless `ms` says otherwise. */
export function showActions(message: string, actions: ToastAction[], ms = ASK_MS) {
  show(message, actions, ms);
}

/** The current offer (Undo or other buttons), if any; rendered above the capture field. */
export function UndoToast() {
  const theme = useTheme();
  const shadows = useShadows();
  const scheme = useColorScheme();
  const current = useSyncExternalStore(subscribe, () => offer, () => offer);
  if (!current) return null;
  // Many buttons (quick picks) or long ones wrap below the message instead of squeezing it.
  const many = current.actions.length > 2 || current.actions.reduce((n, a) => n + a.label.length, 0) > LONG_LABELS;

  return (
    <View
      key={current.key}
      role="alert"
      style={[styles.toast, many && styles.stacked, { backgroundColor: theme.ink, boxShadow: shadows.raised }]}>
      <ThemedText type="small" style={[many ? undefined : styles.text, { color: theme.onInk }]}>
        {current.message}
      </ThemedText>
      <View style={[styles.actions, many && styles.wrap]}>
        {current.actions.map((action) => (
          <Pressable
            key={action.label}
            role="button"
            hitSlop={8}
            onPress={() => {
              if (timer) clearTimeout(timer);
              set(null);
              action.run();
            }}
            style={({ pressed }) => [styles.action, { backgroundColor: theme.onInk + '1A' }, pressed && { opacity: 0.7 }]}>
            <ThemedText type="smallBold" style={{ color: scheme === 'dark' ? theme.accent : theme.marker }}>
              {action.label}
            </ThemedText>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + 2,
    paddingLeft: Spacing.three + 2,
    paddingRight: Spacing.two + 2,
    marginBottom: Spacing.two,
    borderRadius: Radius.lg,
    ...webOnly<ViewStyle>({
      animationKeyframes: [{ '0%': { transform: 'translateY(12px) scale(0.98)', opacity: 0 }, '100%': { transform: 'translateY(0) scale(1)', opacity: 1 } }],
      animationDuration: '260ms',
      animationTimingFunction: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      animationFillMode: 'both',
    }),
  },
  text: {
    flex: 1,
  },
  stacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: Spacing.two,
    paddingRight: Spacing.three,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  action: {
    paddingHorizontal: Spacing.three - 2,
    paddingVertical: 6,
    borderRadius: Radius.pill,
  },
  wrap: {
    flexWrap: 'wrap',
    rowGap: Spacing.two,
  },
});
