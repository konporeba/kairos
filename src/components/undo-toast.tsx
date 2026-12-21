import { useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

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
  const current = useSyncExternalStore(subscribe, () => offer, () => offer);
  if (!current) return null;
  // Many buttons (quick picks) or long ones wrap below the message instead of squeezing it.
  const many = current.actions.length > 2 || current.actions.reduce((n, a) => n + a.label.length, 0) > LONG_LABELS;

  return (
    <View
      role="alert"
      style={[
        styles.toast,
        many && styles.stacked,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
      ]}>
      <ThemedText type="small" style={many ? undefined : styles.text}>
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
            }}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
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
    paddingVertical: Spacing.two + Spacing.one,
    paddingHorizontal: Spacing.three,
    marginBottom: Spacing.two,
    borderRadius: 16,
    borderWidth: 1,
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.15)',
  },
  text: {
    flex: 1,
  },
  stacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  wrap: {
    flexWrap: 'wrap',
    rowGap: Spacing.two,
  },
});
