import { useEffect, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';

/** Quick syncs never flash the banner. */
const SHOW_AFTER_MS = 5_000;
/** Online but still unsynced after this long: something is wrong even without an error. */
const STUCK_AFTER_MS = 10 * 60_000;

function isOnline(): boolean {
  return globalThis.navigator?.onLine !== false;
}

/**
 * "N waiting to sync" once a change has waited more than 5 s; a warning with the error and
 * Retry when sync keeps failing or a change has waited over 10 minutes while online.
 * Nothing is ever dropped from the queue, so the count only falls when the server confirms.
 */
export function SyncBanner() {
  const theme = useTheme();
  const { pendingCount, oldestPendingAt, syncState, lastError, retry } = useTasks();
  const [now, setNow] = useState(() => Date.now());

  // Re-evaluate the age thresholds while something is waiting.
  useEffect(() => {
    if (pendingCount === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [pendingCount]);

  const waitedMs = oldestPendingAt ? now - Date.parse(oldestPendingAt) : 0;
  const failing = syncState === 'failing' || (pendingCount > 0 && waitedMs > STUCK_AFTER_MS && isOnline());
  if (pendingCount === 0 && syncState !== 'failing') return null;
  if (!failing && waitedMs <= SHOW_AFTER_MS) return null;

  const count = `${pendingCount} ${pendingCount === 1 ? 'change' : 'changes'} waiting to sync`;

  if (!failing) {
    return (
      <ThemedView type="backgroundElement" accessibilityRole="summary" style={styles.card}>
        <ThemedText type="small" themeColor="textSecondary">
          {count}
          {syncState === 'offline' ? ' · offline, saved on this device' : ''}
        </ThemedText>
      </ThemedView>
    );
  }

  return (
    <ThemedView
      type="backgroundElement"
      accessibilityRole="alert"
      style={[styles.card, styles.warning, { borderColor: theme.accent }]}>
      <ThemedText type="smallBold">
        {pendingCount > 0 ? `${count} — sync isn't working` : "Sync isn't working"}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {lastError ?? 'Kairos keeps trying. Your changes are saved on this device.'}
      </ThemedText>
      <Pressable accessibilityRole="button" onPress={() => void retry()} hitSlop={8}>
        <ThemedText type="smallBold" style={{ color: theme.accent }}>
          Retry
        </ThemedText>
      </Pressable>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.one,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
  },
  warning: {
    borderWidth: 1,
    paddingVertical: Spacing.three,
  },
});
