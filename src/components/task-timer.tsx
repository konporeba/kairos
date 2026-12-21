import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useStopControl } from '@/components/long-run-prompt';
import { ThemedText } from '@/components/themed-text';
import { showActions } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useTicker } from '@/hooks/use-ticker';
import type { PendingTask } from '@/lib/tasks';
import { elapsedMinutes, elapsedSeconds, formatClock, shortMinutes, timeSpent } from '@/lib/time-entries';

/**
 * The task's timer (S-19, FR-016): Start/Stop, the time so far while it runs and the total from
 * stopped runs. One timer runs at a time: starting here stops the one on another task.
 */
export function TaskTimer({ task }: { task: PendingTask }) {
  const theme = useTheme();
  const { timeEntries, startTimer, taskById } = useTasks();
  const { open, stop, prompt } = useStopControl();
  const runningHere = open?.taskId === task.id;
  const now = useTicker(runningHere);
  const [error, setError] = useState<string | null>(null);
  if (task.deletedAt) return null;

  const total = timeSpent(task.id, timeEntries);
  const other = open && !runningHere ? taskById.get(open.taskId) : undefined;

  async function start() {
    setError(null);
    try {
      const { stopped } = await startTimer(task.id);
      if (stopped) {
        const title = taskById.get(stopped.taskId)?.title ?? 'the other task';
        showActions(`Stopped ${title} · ${shortMinutes(stopped.minutes)}`, []);
      }
    } catch {
      setError("Couldn't start the timer on this device. Try again.");
    }
  }

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Time</ThemedText>
      <View style={styles.row}>
        <ThemedText type="small" style={styles.status} themeColor={runningHere ? undefined : 'textSecondary'}>
          {runningHere && open ? `⏱ Running · ${formatClock(elapsedSeconds(open, now))}` : 'Timer off'}
        </ThemedText>
        {runningHere && open ? (
          <Pressable
            role="button"
            accessibilityLabel={`Stop timer, ${elapsedMinutes(open, now)} minutes`}
            onPress={stop}
            style={[styles.button, { backgroundColor: theme.accent }]}>
            <ThemedText type="smallBold" style={{ color: theme.onAccent }}>
              Stop
            </ThemedText>
          </Pressable>
        ) : (
          <Pressable
            role="button"
            accessibilityLabel="Start timer"
            onPress={() => void start()}
            style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="smallBold">Start</ThemedText>
          </Pressable>
        )}
      </View>
      {prompt}
      {other ? (
        <ThemedText type="small" themeColor="textSecondary">
          Starting stops the timer on “{other.title}”.
        </ThemedText>
      ) : null}
      {total > 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Total {shortMinutes(total)}
        </ThemedText>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  status: {
    flex: 1,
  },
  button: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
});
