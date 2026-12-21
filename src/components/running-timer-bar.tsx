import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { useStopControl } from '@/components/long-run-prompt';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useTicker } from '@/hooks/use-ticker';
import { elapsedMinutes, elapsedSeconds, formatClock, isLongRun, TIMER_CAP_MINUTES } from '@/lib/time-entries';

/**
 * The running timer on Today (S-19): "⏱ <title> · 12:34" with Stop; the title opens the task.
 * After 4 hours it asks "still working?". Nothing shows when no timer runs.
 */
export function RunningTimerBar() {
  const theme = useTheme();
  const { taskById } = useTasks();
  const { open, stop, prompt } = useStopControl();
  const now = useTicker(open !== null);
  if (!open) return null;

  const title = taskById.get(open.taskId)?.title ?? 'A deleted task';
  const long = isLongRun(open, now);
  const time = long ? `${TIMER_CAP_MINUTES / 60}h+ — still working?` : formatClock(elapsedSeconds(open, now));

  return (
    <View style={styles.wrap}>
      <View style={[styles.bar, { backgroundColor: theme.backgroundElement, borderColor: long ? theme.accent : theme.backgroundSelected }]}>
        <Pressable
          role="link"
          style={styles.main}
          accessibilityLabel={`Timer running on ${title}, ${elapsedMinutes(open, now)} minutes. Open the task`}
          onPress={() => router.push({ pathname: '/task/[id]', params: { id: open.taskId } })}>
          <ThemedText type="small" numberOfLines={1}>
            ⏱ {title} · {time}
          </ThemedText>
        </Pressable>
        <Pressable
          role="button"
          hitSlop={8}
          accessibilityLabel={`Stop timer, ${elapsedMinutes(open, now)} minutes`}
          onPress={stop}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Stop
          </ThemedText>
        </Pressable>
      </View>
      {prompt}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
  main: {
    flex: 1,
  },
});
