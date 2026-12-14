import { useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type UndoOffer = { key: number; message: string; undo: () => void };

const UNDO_MS = 5_000;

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

/** Shows "message — Undo" for 5 s; a newer offer replaces the older one. */
export function showUndo(message: string, undo: () => void) {
  if (timer) clearTimeout(timer);
  const key = ++nextKey;
  set({ key, message, undo });
  timer = setTimeout(() => {
    if (offer?.key === key) set(null);
  }, UNDO_MS);
}

/** The current Undo offer, if any; rendered above the capture field. */
export function UndoToast() {
  const theme = useTheme();
  const current = useSyncExternalStore(subscribe, () => offer, () => offer);
  if (!current) return null;

  return (
    <View
      accessibilityRole="alert"
      style={[styles.toast, { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected }]}>
      <ThemedText type="small" style={styles.text}>
        {current.message}
      </ThemedText>
      <Pressable
        accessibilityRole="button"
        hitSlop={8}
        onPress={() => {
          if (timer) clearTimeout(timer);
          set(null);
          current.undo();
        }}>
        <ThemedText type="smallBold" style={{ color: theme.accent }}>
          Undo
        </ThemedText>
      </Pressable>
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
});
