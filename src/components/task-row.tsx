import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { formatDue, type PendingTask } from '@/lib/tasks';

const PRIORITY_MARK = ['', '!', '!!', '!!!'] as const;
const PRIORITY_NAME = ['', 'low priority', 'medium priority', 'high priority'] as const;

/**
 * Checkbox, title, due date/time (overdue in the accent colour), priority marker and a
 * "not synced" mark. The checkbox completes / un-completes; tapping the row opens the editor.
 */
export function TaskRow({ task, now }: { task: PendingTask; now: Date }) {
  const theme = useTheme();
  const { complete } = useTasks();
  const due = formatDue(task, now);
  const done = task.completedAt !== null;

  return (
    <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done }}
        accessibilityLabel={done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`}
        hitSlop={10}
        onPress={() => void complete(task.id, !done)}
        style={[
          styles.check,
          { borderColor: done ? theme.accent : theme.textSecondary, backgroundColor: done ? theme.accent : 'transparent' },
        ]}>
        {done ? (
          <ThemedText type="smallBold" style={[styles.tick, { color: theme.onAccent }]}>
            ✓
          </ThemedText>
        ) : null}
      </Pressable>
      <Pressable
        accessibilityRole="link"
        accessibilityHint="Opens the task to edit it"
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })}
        style={styles.main}>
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
      </Pressable>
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
  check: {
    width: 22,
    height: 22,
    marginTop: 1,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tick: {
    fontSize: 13,
    lineHeight: 16,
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
