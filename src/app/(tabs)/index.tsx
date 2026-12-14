import { Link } from 'expo-router';
import { StyleSheet } from 'react-native';

import { BuildVersion } from '@/components/build-version';
import { JobWarning } from '@/components/job-warning';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { todayTasks } from '@/lib/tasks';

const dateLabel = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
});

export default function TodayScreen() {
  const theme = useTheme();
  const { tasks, loaded } = useTasks();
  const now = new Date();
  const today = todayTasks(tasks, now);

  return (
    <TaskScreen
      header={
        <>
          <ThemedView style={styles.header}>
            <ThemedView style={styles.topRow}>
              <ThemedText type="small" themeColor="textSecondary">
                {dateLabel.format(now)}
              </ThemedText>
              <Link href="/account">
                <ThemedText type="small" style={{ color: theme.accent }}>
                  Account
                </ThemedText>
              </Link>
            </ThemedView>
            <ThemedText type="subtitle">Today</ThemedText>
          </ThemedView>
          <JobWarning />
        </>
      }>
      {today.map((task) => (
        <TaskRow key={task.id} task={task} now={now} />
      ))}

      {loaded && today.length === 0 ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">Nothing for today</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Type below to capture.
          </ThemedText>
        </ThemedView>
      ) : null}

      <BuildVersion style={styles.version} />
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.half,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  version: {
    marginTop: 'auto',
    paddingTop: Spacing.four,
    textAlign: 'center',
  },
});
