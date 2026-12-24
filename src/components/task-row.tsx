import { router } from 'expo-router';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { CheckCircle } from '@/components/check-circle';
import { Icon, type IconName } from '@/components/icon';
import { Pill, QuadrantBadge } from '@/components/pill';
import { PostponeBadge } from '@/components/postpone-badge';
import { TAG_SWATCH } from '@/components/tag-chip';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { statsByTask } from '@/lib/postponements';
import { quadrantOf } from '@/lib/priority';
import { kindLabel, researchSuggested } from '@/lib/research';
import { tagsOf } from '@/lib/tags';
import { formatDay, formatDue, liveParent, localDay, type PendingTask, startedToday } from '@/lib/tasks';
import { daysLate, followUpLabel, isWaiting } from '@/lib/waiting';
import { webOnly } from '@/lib/web-style';

/**
 * Round checkbox in the quadrant's colour, title, then icon-led details: due date/time (overdue in rose), start date when that is why
 * the task is on Today, its parent's title (for a subtask), tags, checklist and subtask progress,
 * quadrant badge (Q1–Q4), the postpone badge (3× · 5d), a bell for reminders, a repeat icon, an hourglass and the person for a
 * waiting task (S-11) with its follow-up, an "AI suggests" mark and a "not synced" mark. The checkbox
 * completes / un-completes; tapping the row opens the editor.
 */
export function TaskRow({
  task,
  now,
  hideParent = false,
  hideList = true,
  bare = false,
  hideBadge = false,
}: {
  task: PendingTask;
  now: Date;
  hideParent?: boolean;
  /** Show the task's list beside its details (views that mix lists, like search and Today). */
  hideList?: boolean;
  /** No hairline under the row: for a row that sits alone on its own card. */
  bare?: boolean;
  /** No Q badge (the day plan shows the quadrant on its rail instead). */
  hideBadge?: boolean;
}) {
  const theme = useTheme();
  const { tags: allTags, taskById, subtasks, suggestedTaskIds, postponements, lists } = useTasks();
  const listById = new Map(lists.map((l) => [l.id, l]));
  const completeTask = useCompleteTask();
  const tags = tagsOf(task, allTags);
  const parent = hideParent ? null : liveParent(task, taskById);
  const children = subtasks(task.id);
  const checklist = task.checklist ?? [];
  const progress = [
    checklist.length > 0 ? { icon: 'checkCircle' as const, label: `${checklist.filter((i) => i.done).length}/${checklist.length}` } : null,
    children.length > 0
      ? { icon: 'tree' as const, label: `${children.filter((t) => t.completedAt !== null).length}/${children.length} subtasks` }
      : null,
  ].filter((x): x is { icon: 'checkCircle' | 'tree'; label: string } => x !== null);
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

  const list = !hideList && task.listId ? listById.get(task.listId) : undefined;
  const hasMeta =
    !!due || !!started || suggests || !!research || !!postponed || reminderCount > 0 || waiting || !!task.pending || !!list ||
    (task.repeatRule && task.dueDate) || progress.length > 0 || tags.length > 0;

  return (
    <View style={[styles.row, bare ? null : { borderBottomColor: theme.border, borderBottomWidth: 1 }]}>
      <View style={styles.check}>
        <CheckCircle
          done={done}
          quadrant={quadrant}
          accessibilityLabel={done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`}
          onPress={() => void completeTask(task, !done)}
        />
      </View>
      <Pressable
        role="link"
        accessibilityHint="Opens the task to edit it"
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })}
        style={(state) => [styles.main, (state as { hovered?: boolean }).hovered ? styles.hovered : null]}>
        {parent ? (
          <View style={styles.parent}>
            <Icon name="subtask" size={12} color={theme.textTertiary} />
            <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1} accessibilityLabel={`Subtask of ${parent.title}`}>
              {parent.title}
            </ThemedText>
          </View>
        ) : null}
        <ThemedText
          style={[styles.title, done ? [styles.done, { color: theme.textTertiary }] : null]}
          accessibilityLabel={`${task.title}${done ? ', done' : ''}`}>
          {task.title}
        </ThemedText>
        {hasMeta && !done ? (
          <View style={styles.meta}>
            {due ? (
              <Meta
                icon={due.overdue ? 'alert' : task.dueTime ? 'clock' : 'calendar'}
                colour={due.overdue ? theme.danger : undefined}
                strong={due.overdue}
                label={due.overdue ? `Overdue · ${due.label}` : due.label}
              />
            ) : null}
            {started ? <Meta icon="sunrise" label={started === 'Today' ? 'Starts today' : `Started ${started}`} /> : null}
            {waiting ? (
              <Meta
                icon="hourglass"
                colour={followLate ? theme.warning : undefined}
                strong={followLate}
                label={`${task.waitingFor}${followUp ? ` · ${followUp}` : ''}`}
                accessibilityLabel={`Waiting for ${task.waitingFor}, ${followUp}`}
              />
            ) : null}
            {list ? <Meta dot={(list.colour && TAG_SWATCH[list.colour]) || theme.textTertiary} label={list.name} /> : null}
            {progress.map((p) => (
              <Meta key={p.label} icon={p.icon} label={p.label} />
            ))}
            {reminderCount > 0 ? (
              <Meta
                icon="bell"
                label={reminderCount > 1 ? String(reminderCount) : ''}
                accessibilityLabel={`${reminderCount} ${reminderCount === 1 ? 'reminder' : 'reminders'}`}
              />
            ) : null}
            {task.repeatRule && task.dueDate ? <Meta icon="repeat" label="" accessibilityLabel="Repeats" /> : null}
            {tags.map((t) => (
              <Meta key={t.id} dot={(t.colour && TAG_SWATCH[t.colour]) || theme.textTertiary} label={`#${t.name}`} />
            ))}
            <PostponeBadge stats={postponed} />
            {research ? (
              <Pill label="Research" icon="globe" tone="accent" accessibilityLabel={`The AI suggests research: ${kindLabel(research)}`} />
            ) : null}
            {suggests ? <Pill label="AI suggests" icon="sparkles" tone="accent" accessibilityLabel="The AI has a suggestion" /> : null}
            {task.pending ? <Meta icon="offline" label="Not synced" accessibilityLabel="Not synced yet" /> : null}
          </View>
        ) : null}
      </Pressable>
      {done || hideBadge ? null : (
        <View style={styles.badge}>
          <QuadrantBadge quadrant={quadrant} />
        </View>
      )}
    </View>
  );
}

/** One detail under the title: icon (or colour dot) and a short label. */
function Meta({
  icon,
  dot,
  label,
  colour,
  strong = false,
  accessibilityLabel,
}: {
  icon?: IconName;
  dot?: string;
  label: string;
  colour?: string;
  strong?: boolean;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const fg = colour ?? theme.textSecondary;
  return (
    <View style={styles.metaItem} accessibilityLabel={accessibilityLabel}>
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      {icon ? <Icon name={icon} size={13} color={fg} strokeWidth={2.1} /> : null}
      {label ? (
        <ThemedText type="caption" style={[{ color: fg }, strong ? styles.strong : null]} numberOfLines={1}>
          {label}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three - 4,
    paddingVertical: Spacing.three - 4,
  },
  check: {
    paddingTop: 1,
  },
  main: {
    flex: 1,
    gap: 5,
    borderRadius: Radius.sm,
    ...webOnly<ViewStyle>({ cursor: 'pointer' }),
  },
  hovered: webOnly<ViewStyle>({ opacity: 0.86 }),
  parent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  title: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: 500,
    letterSpacing: -0.2,
  },
  done: {
    textDecorationLine: 'line-through',
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: Spacing.three - 4,
    rowGap: 6,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  strong: {
    fontWeight: 600,
  },
  badge: {
    paddingTop: 1,
  },
});
