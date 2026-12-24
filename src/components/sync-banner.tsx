import { useEffect, useState } from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';

/** Quick syncs never flash the banner. */
const SHOW_AFTER_MS = 5_000;
/** Online but still unsynced after this long: something is wrong even without an error. */
const STUCK_AFTER_MS = 10 * 60_000;

function isOnline(): boolean {
  return globalThis.navigator?.onLine !== false;
}

const DISCARD_PROMPT = "It never reached the server and will be deleted from this device. This can't be undone.";

function confirmDiscard(title: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(globalThis.confirm?.(`Discard "${title}"?\n\n${DISCARD_PROMPT}`) ?? false);
  }
  return new Promise((resolve) =>
    Alert.alert(`Discard "${title}"?`, DISCARD_PROMPT, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Discard', style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

/** Changes the server refused: kept on the device until the owner retries or discards each one. */
function QuarantineCard() {
  const theme = useTheme();
  const { quarantined, retry, discard } = useTasks();
  if (quarantined.length === 0) return null;

  return (
    <Card tone="danger" role="alert">
      <View style={styles.head}>
        <Icon name="alert" size={16} color={theme.danger} />
        <ThemedText type="smallBold" style={{ color: theme.danger }}>
        {quarantined.length === 1 ? "1 change couldn't sync" : `${quarantined.length} changes couldn't sync`}
        </ThemedText>
      </View>
      {quarantined.map((q) => (
        <View key={q.changeId} style={styles.item}>
          <View style={styles.itemText}>
            <ThemedText type="small">
              {q.isCapture ? 'New task' : 'Change to'} “{q.title}”
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {q.error}
            </ThemedText>
          </View>
          <Button
            label="Discard"
            size="sm"
            variant="ghost"
            onPress={async () => {
              if (await confirmDiscard(q.title)) await discard(q.changeId);
            }}
          />
        </View>
      ))}
      <Button label="Retry" icon="redo" size="sm" variant="primary" onPress={() => void retry()} />
    </Card>
  );
}

/**
 * "N waiting to sync" once a change has waited more than 5 s; a warning with the error and
 * Retry when sync keeps failing or a change has waited over 10 minutes while online. Changes
 * the server refused are listed separately with Retry and Discard. Nothing is ever dropped
 * without the owner choosing Discard, so the count only falls when the server confirms.
 */
export function SyncBanner() {
  return (
    <>
      <QuarantineCard />
      <QueueBanner />
    </>
  );
}

function QueueBanner() {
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
      <View role="summary" style={[styles.quiet, { backgroundColor: theme.backgroundSelected }]}>
        <Icon name={syncState === 'offline' ? 'offline' : 'cloud'} size={15} color={theme.textSecondary} />
        <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
          {count}
          {syncState === 'offline' ? ' · offline, saved on this device' : ''}
        </ThemedText>
      </View>
    );
  }

  return (
    <Card tone="warning" role="alert">
      <View style={styles.head}>
        <Icon name="offline" size={16} color={theme.warning} />
        <ThemedText type="smallBold" style={{ color: theme.warning }}>
          {pendingCount > 0 ? `${count} — sync isn't working` : "Sync isn't working"}
        </ThemedText>
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {lastError ?? 'Kairos keeps trying. Your changes are saved on this device.'}
      </ThemedText>
      <Button label="Retry" icon="redo" size="sm" variant="primary" onPress={() => void retry()} />
    </Card>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  quiet: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.pill,
  },
  flex: {
    flex: 1,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
  },
  itemText: {
    flex: 1,
  },
});
