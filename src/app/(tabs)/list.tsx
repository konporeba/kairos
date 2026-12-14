import { StyleSheet } from 'react-native';

import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { listTasks } from '@/lib/tasks';

export default function ListScreen() {
  const { tasks, loaded } = useTasks();
  const now = new Date();
  const { open, completed } = listTasks(tasks, now);

  return (
    <TaskScreen header={<ThemedText type="subtitle">List</ThemedText>}>
      {open.map((task) => (
        <TaskRow key={task.id} task={task} now={now} />
      ))}

      {loaded && open.length === 0 ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">No open tasks</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Type below to capture.
          </ThemedText>
        </ThemedView>
      ) : null}

      {completed.length > 0 ? (
        <ThemedView style={styles.section}>
          <ThemedText type="smallBold" themeColor="textSecondary">
            Completed in the last 7 days
          </ThemedText>
          {completed.map((task) => (
            <TaskRow key={task.id} task={task} now={now} />
          ))}
        </ThemedView>
      ) : null}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  section: {
    gap: Spacing.one,
    paddingTop: Spacing.four,
  },
});
