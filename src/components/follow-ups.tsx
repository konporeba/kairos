import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { NoticeCard } from '@/components/notice-card';
import { Pill } from '@/components/pill';
import { PICK_MS, showActions, showUndo } from '@/components/undo-toast';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { doneMessage, timePicks } from '@/hooks/use-complete-task';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { formatDay, localDay, type PendingTask, type TaskFields } from '@/lib/tasks';
import { FOLLOW_UP_DAYS, type FollowUpAction, followUpFields, followUpLabel, followUpsDue } from '@/lib/waiting';

/**
 * Follow-ups due today or late (S-11, FR-027), on Today: the in-app nudge that never moves by
 * itself. Each offers "Again in 2 / 3 / 7 days" (counts the follow-up), "Got it" (completes the
 * task) and "Back to me" (no longer waiting: the task joins the owner's plan). Tapping the title
 * opens the task, where another date can be picked. Every action has Undo.
 */
export function FollowUps({ now }: { now: Date }) {
  const theme = useTheme();
  const { tasks } = useTasks();
  const today = localDay(now);
  const due = useMemo(() => followUpsDue(tasks, today), [tasks, today]);

  if (due.length === 0) return null;

  return (
    <NoticeCard
      icon="hourglass"
      tone="q3"
      title="Follow up"
      body={due.length === 1 ? 'Someone owes you an update.' : `${due.length} people owe you an update.`}
      role="region">
      {due.map(({ task, daysLate }) => (
        <View key={task.id} style={[styles.divided, { borderTopColor: theme.border }]}>
          <FollowUpRow task={task} daysLate={daysLate} now={now} />
        </View>
      ))}
    </NoticeCard>
  );
}

/** One follow-up with its actions (on Today, and under "Follow-ups late" in the weekly review). */
export function FollowUpRow({ task, daysLate, now }: { task: PendingTask; daysLate: number; now: Date }) {
  const theme = useTheme();
  const { update, complete, remove, logTime } = useTasks();
  const today = localDay(now);

  // "Got it": done, with Undo (a repeating task's next copy is removed again).
  const gotIt = async () => {
    const result = await complete(task.id, true);
    const undo = () =>
      void (async () => {
        if (result.spawnedId) await remove(result.spawnedId);
        await update(task.id, { completed_at: null, board_status: task.boardStatus });
      })();
    const picks = timePicks(task.id, result, logTime);
    if (picks.length > 0) {
      showActions(`Got it · ${doneMessage(result)} · how long did it take?`, [...picks, { label: 'Undo', run: undo }], PICK_MS);
    } else {
      showUndo(`Got it · ${doneMessage(result)}`, undo);
    }
  };

  const act = (action: FollowUpAction) => {
    const fields = followUpFields(task, action, today);
    const before: TaskFields = {
      waiting_for: task.waitingFor,
      follow_up_on: task.followUpOn,
      follow_up_count: task.followUpCount,
      followed_up_on: task.followedUpOn,
    };
    // "Back to me" may move a past due date to today; Undo puts it back.
    if ('due_date' in fields) before.due_date = task.dueDate;
    void update(task.id, fields);
    const message =
      action.kind === 'back'
        ? `Back to you: ${task.title}`
        : `Followed up · next ${formatDay(fields.follow_up_on as string, null, now)}`;
    showUndo(message, () => void update(task.id, before));
  };

  return (
    <View style={styles.item}>
      <Pressable
        role="link"
        accessibilityHint="Opens the task, to pick another follow-up date"
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })}
        style={styles.head}>
        <View style={[styles.avatar, { backgroundColor: theme.q3Soft }]}>
          <ThemedText type="smallBold" style={{ color: theme.q3 }}>
            {initials(task.waitingFor ?? '?')}
          </ThemedText>
        </View>
        <View style={styles.flex}>
          <ThemedText type="smallBold" numberOfLines={2}>
            {task.title}
          </ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">
            {task.waitingFor} ·{' '}
            <ThemedText type="caption" style={{ color: daysLate > 0 ? theme.danger : theme.textSecondary }}>
              {followUpLabel(task, today, (d) => formatDay(d, null, now))}
            </ThemedText>
            {task.followUpCount > 0 ? ` · followed up ${task.followUpCount}×` : ''}
          </ThemedText>
        </View>
      </Pressable>
      <View style={styles.actions}>
        <ThemedText type="kicker" themeColor="textTertiary">
          Again in
        </ThemedText>
        {FOLLOW_UP_DAYS.map((days) => (
          <Pill
            key={days}
            label={`${days}d`}
            tone="outline"
            accessibilityLabel={`Followed up: again in ${days} days`}
            onPress={() => act({ kind: 'again', days })}
          />
        ))}
        <View style={styles.spacer} />
        <Button label="Got it" icon="check" size="sm" variant="soft" accessibilityLabel={`Got it: ${task.title}`} onPress={() => void gotIt()} />
        <Button label="Back to me" size="sm" variant="ghost" accessibilityLabel={`Back to me: ${task.title}`} onPress={() => act({ kind: 'back' })} />
      </View>
    </View>
  );
}

/** "Anna (Northwind)" → "AN". */
function initials(name: string): string {
  const words = name.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?';
}

const styles = StyleSheet.create({
  divided: {
    borderTopWidth: 1,
    paddingTop: Spacing.three - 4,
  },
  item: {
    gap: Spacing.two + 2,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: {
    flex: 1,
    gap: 2,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  spacer: {
    flexGrow: 1,
  },
});
