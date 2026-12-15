import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { TagChip } from '@/components/tag-chip';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { QUADRANT_LABEL, quadrantOf } from '@/lib/priority';
import { tagsOf } from '@/lib/tags';
import { formatDay, formatDue, type PendingTask, startedToday } from '@/lib/tasks';

/**
 * Checkbox, title, due date/time (overdue in the accent colour), start date when that is why
 * the task is on Today, its tags, quadrant badge (Q1–Q4) and a "not synced" mark. The checkbox
 * completes / un-completes; tapping the row opens the editor.
 */
export function TaskRow({ task, now }: { task: PendingTask; now: Date }) {
  const theme = useTheme();
  const { complete, tags: allTags } = useTasks();
  const tags = tagsOf(task, allTags);
  const due = formatDue(task, now);
  const done = task.completedAt !== null;
  const { quadrant } = quadrantOf(task, now);
  const started = !done && startedToday(task, now) && task.startDate ? formatDay(task.startDate, task.startTime, now) : null;

  return (
    <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <Pressable
        role="checkbox"
        aria-checked={done}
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
        role="link"
        accessibilityHint="Opens the task to edit it"
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })}
        style={styles.main}>
        <ThemedText
          style={done ? [styles.done, { color: theme.textSecondary }] : undefined}
          accessibilityLabel={`${task.title}${done ? ', done' : ''}`}>
          {task.title}
        </ThemedText>
        {tags.length > 0 ? (
          <View style={styles.meta}>
            {tags.map((t) => (
              <TagChip key={t.id} name={t.name} colour={t.colour} />
            ))}
          </View>
        ) : null}
        {due || started || task.pending ? (
          <View style={styles.meta}>
            {due ? (
              <ThemedText
                type="small"
                themeColor={due.overdue ? undefined : 'textSecondary'}
                style={due.overdue ? { color: theme.accent } : undefined}>
                {due.overdue ? `Overdue · ${due.label}` : due.label}
              </ThemedText>
            ) : null}
            {started ? (
              <ThemedText type="small" themeColor="textSecondary">
                {started === 'Today' ? 'Starts today' : `Started ${started}`}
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
      {done ? null : (
        <View
          accessibilityLabel={QUADRANT_LABEL[quadrant]}
          style={[
            styles.badge,
            quadrant === 1
              ? { backgroundColor: theme.accent }
              : { borderColor: quadrant === 4 ? theme.backgroundSelected : theme.textSecondary, borderWidth: 1 },
          ]}>
          <ThemedText
            type="smallBold"
            style={[styles.badgeText, { color: quadrant === 1 ? theme.onAccent : theme.textSecondary }]}>
            Q{quadrant}
          </ThemedText>
        </View>
      )}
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
  badge: {
    marginTop: 1,
    paddingHorizontal: Spacing.two,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 12,
    lineHeight: 20,
  },
});
