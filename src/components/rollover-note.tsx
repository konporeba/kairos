import { StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { MoveTo } from '@/components/move-to';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { rolloverReason } from '@/lib/postponements';
import { localDay, type PendingTask } from '@/lib/tasks';

/**
 * Under a task the nightly roll-over moved to today: "Moved from Mon 15 Dec — not done · 3rd
 * postponement, 5 days late", with Move to…. Nothing for any other task.
 */
export function RolloverNote({ task, now }: { task: PendingTask; now: Date }) {
  const theme = useTheme();
  const { postponements } = useTasks();
  const reason = task.completedAt ? null : rolloverReason(task.id, localDay(now), postponements);
  if (!reason) return null;
  return (
    <View style={styles.box}>
      <View style={styles.reason}>
        <Icon name="redo" size={13} color={theme.warning} />
        <ThemedText type="caption" style={[styles.flex, { color: theme.warning }]}>
          {reason}
        </ThemedText>
      </View>
      <MoveTo task={task} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    paddingLeft: 36,
    paddingBottom: Spacing.three - 4,
  },
  reason: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  flex: {
    flex: 1,
  },
});
