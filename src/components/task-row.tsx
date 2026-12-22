import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { PostponeBadge } from '@/components/postpone-badge';
import { TagChip } from '@/components/tag-chip';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { statsByTask } from '@/lib/postponements';
import { QUADRANT_LABEL, quadrantOf } from '@/lib/priority';
import { kindLabel, researchSuggested } from '@/lib/research';
import { tagsOf } from '@/lib/tags';
import { formatDay, formatDue, liveParent, localDay, type PendingTask, startedToday } from '@/lib/tasks';
import { daysLate, followUpLabel, isWaiting } from '@/lib/waiting';

/**
 * Checkbox, title, due date/time (overdue in the accent colour), start date when that is why
 * the task is on Today, its parent's title (for a subtask), tags, checklist and subtask progress,
 * quadrant badge (Q1–Q4), the postpone badge (↻3 · 5d), a bell for reminders, 🔁 for a repeat, ⏳ and the person for a
 * waiting task (S-11) with its follow-up, an "AI suggests" mark and a "not synced" mark. The checkbox
 * completes / un-completes; tapping the row opens the editor.
 */
export function TaskRow({ task, now, hideParent = false }: { task: PendingTask; now: Date; hideParent?: boolean }) {
  const theme = useTheme();
  const { tags: allTags, taskById, subtasks, suggestedTaskIds, postponements } = useTasks();
  const completeTask = useCompleteTask();
  const tags = tagsOf(task, allTags);
  const parent = hideParent ? null : liveParent(task, taskById);
  const children = subtasks(task.id);
  const checklist = task.checklist ?? [];
  const progress = [
    checklist.length > 0 ? `☑ ${checklist.filter((i) => i.done).length}/${checklist.length}` : null,
    children.length > 0
      ? `${children.filter((t) => t.completedAt !== null).length}/${children.length} subtasks`
      : null,
  ].filter((x): x is string => x !== null);
  const due = formatDue(task, now);
  const done = task.completedAt !== null;
  const { quadrant } = quadrantOf(task, now);
  const suggests = !done && suggestedTaskIds.has(task.id);
  const research = researchSuggested(task);
  const postponed = statsByTask(postponements).get(task.id);
  const reminderCount = done ? 0 : (task.reminders ?? []).length;
  const waiting = isWaiting(task);
  const followLate = waiting && daysLate(task, localDay(now)) >= 0;
  const followUp = waiting ? followUpLabel(task, localDay(now), (d) => formatDay(d, null, now)) : '';
  const started = !done && startedToday(task, now) && task.startDate ? formatDay(task.startDate, task.startTime, now) : null;

  return (
    <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <Pressable
        role="checkbox"
        aria-checked={done}
        accessibilityLabel={done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`}
        hitSlop={10}
        onPress={() => void completeTask(task, !done)}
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
        {parent ? (
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} accessibilityLabel={`Subtask of ${parent.title}`}>
            ↳ {parent.title}
          </ThemedText>
        ) : null}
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
        {progress.length > 0 ? (
          <View style={styles.meta}>
            {progress.map((p) => (
              <ThemedText key={p} type="small" themeColor="textSecondary">
                {p}
              </ThemedText>
            ))}
          </View>
        ) : null}
        {due || started || suggests || research || postponed || reminderCount > 0 || waiting || task.pending ? (
          <View style={styles.meta}>
            {due ? (
              <ThemedText
                type="small"
                themeColor={due.overdue ? undefined : 'textSecondary'}
                style={due.overdue ? { color: theme.accent } : undefined}>
                {due.overdue ? `Overdue · ${due.label}` : due.label}
              </ThemedText>
            ) : null}
            {reminderCount > 0 ? (
              <ThemedText
                type="small"
                themeColor="textSecondary"
                accessibilityLabel={`${reminderCount} ${reminderCount === 1 ? 'reminder' : 'reminders'}`}>
                🔔{reminderCount > 1 ? ` ${reminderCount}` : ''}
              </ThemedText>
            ) : null}
            {task.repeatRule && task.dueDate ? (
              <ThemedText type="small" themeColor="textSecondary" accessibilityLabel="Repeats">
                🔁
              </ThemedText>
            ) : null}
            {waiting ? (
              <ThemedText
                type="small"
                themeColor={followLate ? undefined : 'textSecondary'}
                style={followLate ? { color: theme.accent } : undefined}
                accessibilityLabel={`Waiting for ${task.waitingFor}, ${followUp}`}>
                ⏳ {task.waitingFor}
                {followUp ? ` · ${followUp}` : ''}
              </ThemedText>
            ) : null}
            <PostponeBadge stats={postponed} />
            {started ? (
              <ThemedText type="small" themeColor="textSecondary">
                {started === 'Today' ? 'Starts today' : `Started ${started}`}
              </ThemedText>
            ) : null}
            {research ? (
              <ThemedText type="small" style={{ color: theme.accent }} accessibilityLabel={`The AI suggests research: ${kindLabel(research)}`}>
                🔎 Research
              </ThemedText>
            ) : null}
            {suggests ? (
              <ThemedText type="small" style={{ color: theme.accent }} accessibilityLabel="The AI has a suggestion">
                ✦ AI suggests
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
