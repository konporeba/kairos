import { StyleSheet, View } from 'react-native';

import { MoveTo } from '@/components/move-to';
import { PostponeBadge } from '@/components/postpone-badge';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { dayLabel } from '@/lib/calendar-import';
import { canMoveRollover, historyOf, postponeStats } from '@/lib/postponements';
import { localDay, type PendingTask } from '@/lib/tasks';

/**
 * "Postponed" on the task screen: every move of the due date to a later day, newest first, who
 * made it and how many days it slipped; Move to… while today's roll-over still stands.
 */
export function PostponeHistory({ task, onMoved }: { task: PendingTask; onMoved?: (date: string) => void }) {
  const { postponements } = useTasks();
  const entries = historyOf(task.id, postponements);
  if (entries.length === 0) return null;
  const stats = postponeStats(task.id, postponements);
  const movable = !task.completedAt && canMoveRollover(task.id, localDay(new Date()), postponements);

  return (
    <View style={styles.section} role="region" accessibilityLabel="Postponed">
      <View style={styles.head}>
        <ThemedText type="smallBold">Postponed</ThemedText>
        <PostponeBadge stats={stats} />
      </View>
      {entries.map((e) => (
        <ThemedText key={e.id} type="small" themeColor="textSecondary">
          {dayLabel(localDay(new Date(e.createdAt)))}: {dayLabel(e.fromDate)} → {dayLabel(e.toDate)} · {e.by} · {e.days}{' '}
          {e.days === 1 ? 'day' : 'days'}
        </ThemedText>
      ))}
      {movable ? <MoveTo task={task} onMoved={onMoved} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.one,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
