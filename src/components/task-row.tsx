import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDue, type PendingTask } from '@/lib/tasks';

const PRIORITY_MARK = ['', '!', '!!', '!!!'] as const;
const PRIORITY_NAME = ['', 'low priority', 'medium priority', 'high priority'] as const;

/** Title, due date/time (overdue in the accent colour), priority marker and a "not synced" mark. */
export function TaskRow({ task, now }: { task: PendingTask; now: Date }) {
  const theme = useTheme();
  const due = formatDue(task, now);
  const done = task.completedAt !== null;

  return (
    <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <View style={styles.main}>
        <ThemedText
          style={done ? [styles.done, { color: theme.textSecondary }] : undefined}
          accessibilityLabel={`${task.title}${done ? ', done' : ''}`}>
          {task.title}
        </ThemedText>
        {due || task.pending ? (
          <View style={styles.meta}>
            {due ? (
              <ThemedText
                type="small"
                themeColor={due.overdue ? undefined : 'textSecondary'}
                style={due.overdue ? { color: theme.accent } : undefined}>
                {due.overdue ? `Overdue · ${due.label}` : due.label}
              </ThemedText>
            ) : null}
            {task.pending ? (
              <ThemedText type="small" themeColor="textSecondary" accessibilityLabel="Not synced yet">
                ○ Not synced
              </ThemedText>
            ) : null}
          </View>
        ) : null}
      </View>
      {task.priority > 0 ? (
        <ThemedText
          type="smallBold"
          accessibilityLabel={PRIORITY_NAME[task.priority]}
          style={{ color: task.priority === 3 ? theme.accent : theme.textSecondary }}>
          {PRIORITY_MARK[task.priority]}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  main: {
    flex: 1,
    gap: Spacing.half,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  done: {
    textDecorationLine: 'line-through',
  },
});
