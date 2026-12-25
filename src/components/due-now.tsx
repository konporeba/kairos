import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { openTask } from '@/components/open-task';
import { Button } from '@/components/button';
import { NoticeCard } from '@/components/notice-card';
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
    <NoticeCard
      icon="bell"
      tone="q3"
      title="Due now"
      body={items.length === 1 ? 'A reminder fired on an open task.' : `${items.length} reminders fired on open tasks.`}
      role="region">
      {items.map((item) => (
        <View key={`${item.task.id}|${item.key}`} style={[styles.row, { borderTopColor: theme.border }]}>
          <Pressable
            role="link"
            style={styles.main}
            onPress={() => openTask(item.task.id)}>
            <ThemedText type="smallBold" numberOfLines={2}>
              {item.task.title}
            </ThemedText>
            <ThemedText type="mono" themeColor="textSecondary">
              REMINDER · {timeOf(item.at)}
            </ThemedText>
          </Pressable>
          <Button
            label="Got it"
            icon="check"
            size="sm"
            variant="soft"
            accessibilityLabel={`Got it: ${item.task.title}`}
            onPress={() => setDismissed(dismissReminder(`${item.task.id}|${item.key}`))}
          />
        </View>
      ))}
      {pushOn ? null : (
        <Button label="Turn on reminders on this device" icon="bell" size="sm" variant="ghost" role="link" onPress={() => router.push('/account')} />
      )}
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.two + 2,
    borderTopWidth: 1,
  },
  main: {
    flex: 1,
    gap: 3,
  },
});
