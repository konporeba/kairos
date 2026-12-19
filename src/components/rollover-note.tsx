import { StyleSheet, View } from 'react-native';

import { MoveTo } from '@/components/move-to';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { rolloverReason } from '@/lib/postponements';
import { localDay, type PendingTask } from '@/lib/tasks';

/**
 * Under a task the nightly roll-over moved to today: "Moved from Mon 15 Dec — not done · 3rd
 * postponement, 5 days late", with Move to…. Nothing for any other task.
 */
export function RolloverNote({ task, now }: { task: PendingTask; now: Date }) {
  const { postponements } = useTasks();
  const reason = task.completedAt ? null : rolloverReason(task.id, localDay(now), postponements);
  if (!reason) return null;
  return (
    <View style={styles.box}>
      <ThemedText type="small" themeColor="textSecondary">
        {reason}
      </ThemedText>
      <MoveTo task={task} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.one,
    paddingLeft: Spacing.five,
    paddingBottom: Spacing.two,
  },
});
