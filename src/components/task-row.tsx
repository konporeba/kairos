import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { CheckCircle } from '@/components/check-circle';
import { Icon, type IconName } from '@/components/icon';
import { useOpenTask } from '@/components/open-task';
import { PostponeBadge } from '@/components/postpone-badge';
import { TAG_SWATCH } from '@/components/tag-chip';
import { openTaskMenu } from '@/components/task-menu';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useContextMenu } from '@/hooks/use-context-menu';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { statsByTask } from '@/lib/postponements';
import { quadrantOf } from '@/lib/priority';
import { displayName, iconFor } from '@/lib/list-icons';
import { kindLabel, researchSuggested } from '@/lib/research';
import { tagsOf } from '@/lib/tags';
import { formatDay, formatDue, liveParent, localDay, type PendingTask, startedToday } from '@/lib/tasks';
import { daysLate, followUpLabel, isWaiting } from '@/lib/waiting';
import { webOnly } from '@/lib/web-style';

/**
 * One task, TickTick-style: the round checkbox in its priority (quadrant) colour, the title,
 * and on the right the due date (rose when overdue) with a repeat and a reminder icon. Under the
 * title, one quiet line of details: the parent (for a subtask shown alone), the list (in views
 * that mix lists), tags, checklist and subtask progress, who it waits on, the chronic-postpone badge,
 * and small marks for research, an AI suggestion and "not synced". The checkbox completes /
 * reopens; the row opens the task. Long-press (or right-click on the web) opens TickTick's row
 * menu: date, priority, move, tags, duplicate, delete.
 */
export function TaskRow({
  task,
  now,
  hideParent = false,
  hideList = true,
  bare = false,
  details = true,
  indent = false,
}: {
  task: PendingTask;
  now: Date;
  hideParent?: boolean;
  /** Show the task's list in its details (views that mix lists, like search and Today). */
  hideList?: boolean;
  /** No hairline under the row: for a row that sits alone on its own card. */
  bare?: boolean;
  /** Kept for callers from before the TickTick-style row; the quadrant shows on the checkbox. */
  hideBadge?: boolean;
  /** The line of details under the title ("Hide details" in a list's ⋯ menu turns it off). */
  details?: boolean;
  /** A subtask under its parent. */
  indent?: boolean;
}) {
  const theme = useTheme();
  const { tags: allTags, taskById, subtasks, suggestedTaskIds, postponements, lists } = useTasks();
  const completeTask = useCompleteTask();
  const openTask = useOpenTask();
  // Right-click on the web opens the row menu instead of the browser's.
  const rowRef = useContextMenu(() => openTaskMenu(task.id));
  const done = task.completedAt !== null;
  const { quadrant } = quadrantOf(task, now);
  const due = formatDue(task, now);
  const today = localDay(now);
  const started = !done && !due && startedToday(task, now) && task.startDate ? formatDay(task.startDate, task.startTime, now) : null;
  const dateLabel = due ? due.label : started ? `Started ${started === 'Today' ? 'today' : started}` : null;
  const dateColour = due?.overdue ? theme.danger : task.dueDate === today ? theme.accent : theme.textSecondary;
  const reminders = done ? 0 : (task.reminders ?? []).length;
  const repeats = !!task.repeatRule && !!task.dueDate;

  const tags = tagsOf(task, allTags);
  const parent = hideParent || indent ? null : liveParent(task, taskById);
  const children = subtasks(task.id);
  const checklist = task.checklist ?? [];
  const list = !hideList && task.listId ? lists.find((l) => l.id === task.listId && !l.deletedAt) : undefined;
  const waiting = isWaiting(task);
  const followLate = waiting && daysLate(task, today) >= 0;
  const followUp = waiting ? followUpLabel(task, today, (d) => formatDay(d, null, now)) : '';
  // Rows mark only chronic postponers (FR-028): a single nightly roll-over is common and the
  // task page shows every count.
  const stats = statsByTask(postponements).get(task.id);
  const postponed = stats?.chronic ? stats : undefined;
  const research = !done && researchSuggested(task);
  const suggests = !done && suggestedTaskIds.has(task.id);

  const meta: { key: string; icon?: IconName; iconColour?: string; label: string; colour?: string; a11y?: string }[] = [];
  if (parent) meta.push({ key: 'parent', icon: 'subtask', label: parent.title, a11y: `Subtask of ${parent.title}` });
  if (list) meta.push({ key: 'list', icon: iconFor(list, 'list'), iconColour: (list.colour && TAG_SWATCH[list.colour]) || undefined, label: displayName(list.name) });
  if (waiting) {
    meta.push({
      key: 'waiting',
      icon: 'hourglass',
      label: `${task.waitingFor}${followUp ? ` · ${followUp}` : ''}`,
      colour: followLate ? theme.warning : undefined,
      a11y: `Waiting for ${task.waitingFor}, ${followUp}`,
    });
  }
  if (checklist.length > 0) meta.push({ key: 'checklist', icon: 'checkCircle', label: `${checklist.filter((i) => i.done).length}/${checklist.length}` });
  if (children.length > 0 && !indent) {
    meta.push({ key: 'subtasks', icon: 'tree', label: `${children.filter((t) => t.completedAt !== null).length}/${children.length}`, a11y: 'subtasks done' });
  }
  if (task.notes) meta.push({ key: 'notes', icon: 'notes', label: '', a11y: 'Has notes' });
  for (const t of tags) meta.push({ key: `tag-${t.id}`, icon: iconFor(t, 'tag'), iconColour: (t.colour && TAG_SWATCH[t.colour]) || undefined, label: displayName(t.name), a11y: `Tag ${displayName(t.name)}` });

  const marks = !done && (postponed || research || suggests || task.pending);
  const showDetails = details && !done && (meta.length > 0 || marks);

  return (
    <View style={[styles.row, indent && styles.indent, bare ? null : { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
      <View style={styles.check}>
        <CheckCircle
          done={done}
          quadrant={quadrant}
          size={indent ? 20 : 22}
          accessibilityLabel={done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`}
          onPress={() => void completeTask(task, !done)}
        />
      </View>
      <Pressable
        ref={rowRef}
        role="link"
        accessibilityHint="Opens the task. Long-press for date, priority, move and more"
        onPress={() => openTask(task.id)}
        onLongPress={() => openTaskMenu(task.id)}
        delayLongPress={400}
        style={(state) => [
          styles.main,
          (state as { hovered?: boolean }).hovered || state.pressed ? { backgroundColor: theme.backgroundSelected } : null,
          webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 120ms ease' }),
        ]}>
        <View style={styles.titleRow}>
          <ThemedText
            numberOfLines={2}
            style={[styles.title, done ? [styles.done, { color: theme.textTertiary }] : null]}
            accessibilityLabel={`${task.title}${done ? ', done' : ''}`}>
            {task.title}
          </ThemedText>
          {!done && (dateLabel || repeats || reminders > 0) ? (
            <View style={styles.right}>
              {repeats ? <Icon name="repeat" size={13} color={theme.textTertiary} /> : null}
              {reminders > 0 ? <Icon name="bell" size={13} color={theme.textTertiary} /> : null}
              {dateLabel ? (
                <ThemedText
                  type="caption"
                  numberOfLines={1}
                  style={[styles.date, { color: dateColour }, due?.overdue ? styles.strong : null]}
                  accessibilityLabel={`${due?.overdue ? 'Overdue, ' : ''}${dateLabel}${repeats ? ', repeats' : ''}${reminders ? `, ${reminders} ${reminders === 1 ? 'reminder' : 'reminders'}` : ''}`}>
                  {dateLabel}
                </ThemedText>
              ) : null}
            </View>
          ) : null}
        </View>
        {showDetails ? (
          <View style={styles.meta}>
            {meta.map((m) => (
              <View key={m.key} style={styles.metaItem} accessibilityLabel={m.a11y}>
                {m.icon ? <Icon name={m.icon} size={12} color={m.colour ?? m.iconColour ?? theme.textTertiary} strokeWidth={2.1} /> : null}
                {m.label ? (
                  <ThemedText type="caption" numberOfLines={1} style={[styles.metaText, { color: m.colour ?? theme.textSecondary }]}>
                    {m.label}
                  </ThemedText>
                ) : null}
              </View>
            ))}
            <PostponeBadge stats={postponed} />
            {research ? (
              <View style={styles.metaItem} accessibilityLabel={`The AI suggests research: ${kindLabel(research)}`}>
                <Icon name="globe" size={12} color={theme.accent} />
              </View>
            ) : null}
            {suggests ? (
              <View style={styles.metaItem} accessibilityLabel="The AI has a suggestion">
                <Icon name="sparkles" size={12} color={theme.accent} />
              </View>
            ) : null}
            {task.pending ? (
              <View style={styles.metaItem} accessibilityLabel="Not synced yet">
                <Icon name="offline" size={12} color={theme.textTertiary} />
              </View>
            ) : null}
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + 2,
    paddingVertical: Spacing.one,
  },
  indent: {
    paddingLeft: Spacing.four + 2,
  },
  check: {
    paddingTop: Spacing.two + 1,
  },
  main: {
    flex: 1,
    gap: 3,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.one + 2,
    marginLeft: -(Spacing.one + 2),
    borderRadius: Radius.sm,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  title: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: 500,
    letterSpacing: -0.15,
  },
  done: {
    textDecorationLine: 'line-through',
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingTop: 3,
    flexShrink: 0,
    maxWidth: '45%',
  },
  date: {
    fontVariant: ['tabular-nums'],
  },
  strong: {
    fontWeight: 600,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: Spacing.three - 6,
    rowGap: 4,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    maxWidth: 220,
  },
  metaText: {
    fontSize: 12,
    lineHeight: 16,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
