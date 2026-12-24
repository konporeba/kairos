import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { useStopControl } from '@/components/long-run-prompt';
import { ThemedText } from '@/components/themed-text';
import { IconButton } from '@/components/button';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useTicker } from '@/hooks/use-ticker';
import { elapsedMinutes, elapsedSeconds, formatClock, isLongRun, TIMER_CAP_MINUTES } from '@/lib/time-entries';

/**
 * The running timer on Today (S-19): an ink bar with the title, the clock and Stop; the title opens the task.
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
      <View style={[styles.bar, { backgroundColor: theme.ink, borderColor: long ? theme.warning : theme.ink }]}>
        <View style={[styles.pulse, { backgroundColor: long ? theme.warning : theme.accent }]} />
        <Pressable
          role="link"
          style={styles.main}
          accessibilityLabel={`Timer running on ${title}, ${elapsedMinutes(open, now)} minutes. Open the task`}
          onPress={() => router.push({ pathname: '/task/[id]', params: { id: open.taskId } })}>
          <ThemedText type="caption" numberOfLines={1} style={{ color: theme.onInk, opacity: 0.7 }}>
            Timer running
          </ThemedText>
          <ThemedText type="smallBold" numberOfLines={1} style={{ color: theme.onInk }}>
            {title}
          </ThemedText>
        </Pressable>
        <ThemedText type="mono" style={[styles.clock, { color: long ? theme.warning : theme.onInk }]}>
          {time}
        </ThemedText>
        <IconButton
          icon="stop"
          size="sm"
          variant="accent"
          accessibilityLabel={`Stop timer, ${elapsedMinutes(open, now)} minutes`}
          onPress={stop}
        />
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
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: 18,
    borderWidth: 1,
  },
  pulse: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  clock: {
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  main: {
    flex: 1,
  },
});
