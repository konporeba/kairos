import { Link, router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dismissedReminders, dismissReminder } from '@/lib/device-prefs';
import { pushState } from '@/lib/push';
import { dueNow } from '@/lib/reminders';

function timeOf(at: Date): string {
  return at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * Reminders that fired today on tasks still open (S-10): the in-app fallback, so a reminder is
 * never only a notification. "Got it" hides one on this device. When this device does not get
 * notifications, a link leads to turning them on.
 */
export function DueNow({ now }: { now: Date }) {
  const theme = useTheme();
  const { tasks, settings } = useTasks();
  const [dismissed, setDismissed] = useState(dismissedReminders);
  const items = useMemo(() => dueNow(tasks, settings.timeZone, now, dismissed), [tasks, settings.timeZone, now, dismissed]);
  const [pushOn, setPushOn] = useState(true);

  useEffect(() => {
    let live = true;
    void pushState().then((state) => {
      if (live) setPushOn(state === 'on' || state === 'unsupported');
    });
    return () => {
      live = false;
    };
  }, []);

  if (items.length === 0) return null;
  return (
    <View style={[styles.box, { borderColor: theme.accent }]} accessibilityLabel="Reminders due now">
      <ThemedText type="smallBold">Due now</ThemedText>
      {items.map((item) => (
        <View key={`${item.task.id}|${item.key}`} style={styles.row}>
          <Pressable
            role="link"
            style={styles.main}
            onPress={() => router.push({ pathname: '/task/[id]', params: { id: item.task.id } })}>
            <ThemedText type="small">🔔 {item.task.title}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Reminder at {timeOf(item.at)}
            </ThemedText>
          </Pressable>
          <Pressable
            role="button"
            accessibilityLabel={`Got it: ${item.task.title}`}
            hitSlop={8}
            onPress={() => setDismissed(dismissReminder(`${item.task.id}|${item.key}`))}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Got it
            </ThemedText>
          </Pressable>
        </View>
      ))}
      {pushOn ? null : (
        <Link href="/account">
          <ThemedText type="small" style={{ color: theme.accent }}>
            Turn on reminders on this device
          </ThemedText>
        </Link>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  main: {
    flex: 1,
    gap: Spacing.half,
  },
});
