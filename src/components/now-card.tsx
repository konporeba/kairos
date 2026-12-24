import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { Kicker } from '@/components/kicker';
import { showActions } from '@/components/undo-toast';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { DayPlanResult, Slot } from '@/lib/day-plan';
import { minutesOf } from '@/lib/settings';
import type { PendingTask } from '@/lib/tasks';
import { openTimer, shortMinutes } from '@/lib/time-entries';

function titleOf(slot: Slot<PendingTask>): string {
  return slot.kind === 'task' ? slot.task.title : slot.meeting.title || 'Meeting';
}

/** The slot running at `now` and the one after it, among the plan's open items. */
export function nowAndNext(plan: DayPlanResult<PendingTask>, now: Date) {
  const at = now.getHours() * 60 + now.getMinutes();
  const live = plan.slots.filter((s) => s.kind === 'meeting' || s.task.completedAt === null);
  const current = live.find((s) => minutesOf(s.start) <= at && at < minutesOf(s.end)) ?? null;
  const next = live.find((s) => minutesOf(s.start) > at && s !== current) ?? null;
  return { current, next };
}

/**
 * Focus on Today: what the plan has on right now (with Start timer and Done for a task), or
 * what comes next and in how long, plus the item after it. Hidden when the plan has nothing
 * left for today.
 */
export function NowCard({ plan, now }: { plan: DayPlanResult<PendingTask>; now: Date }) {
  const theme = useTheme();
  const { timeEntries, startTimer, taskById } = useTasks();
  const completeTask = useCompleteTask();
  const { current, next } = nowAndNext(plan, now);
  if (!current && !next) return null;

  const focus = current ?? next!;
  const after = current ? next : null;
  const at = now.getHours() * 60 + now.getMinutes();
  const inMinutes = minutesOf(focus.start) - at;
  const running = openTimer(timeEntries);
  const timing = focus.kind === 'task' && running?.taskId === focus.task.id;
  const isMeeting = focus.kind === 'meeting';

  async function start(task: PendingTask) {
    const { stopped } = await startTimer(task.id);
    if (stopped) showActions(`Stopped ${taskById.get(stopped.taskId)?.title ?? 'the other task'} · ${shortMinutes(stopped.minutes)}`, []);
  }

  return (
    <Card tone={isMeeting ? 'q2' : 'accent'} style={styles.card}>
      <Kicker tone={isMeeting ? 'q2' : 'accent'}>
        {current ? `Now · until ${focus.end}` : `Up next · ${focus.start} · in ${shortMinutes(Math.max(1, inMinutes))}`}
      </Kicker>
      <Pressable
        role="link"
        disabled={isMeeting}
        accessibilityHint={isMeeting ? undefined : 'Opens the task'}
        onPress={() => focus.kind === 'task' && router.push({ pathname: '/task/[id]', params: { id: focus.task.id } })}>
        <ThemedText type="headline" style={styles.title} numberOfLines={3}>
          {isMeeting ? <Icon name="users" size={18} color={theme.q2} /> : null}
          {isMeeting ? ' ' : ''}
          {titleOf(focus)}
        </ThemedText>
      </Pressable>
      {focus.kind === 'task' ? (
        <View style={styles.actions}>
          {timing ? (
            <Button label="Timer running" icon="timer" size="sm" variant="secondary" role="link" onPress={() => router.push({ pathname: '/task/[id]', params: { id: focus.task.id } })} />
          ) : (
            <Button label="Start timer" icon="play" size="sm" variant="primary" onPress={() => void start(focus.task)} />
          )}
          <Button label="Done" icon="check" size="sm" variant="secondary" accessibilityLabel={`Complete "${focus.task.title}"`} onPress={() => void completeTask(focus.task, true)} />
        </View>
      ) : null}
      {after ? (
        <View style={[styles.after, { borderTopColor: isMeeting ? theme.q2 + '33' : theme.accent + '33' }]}>
          <ThemedText type="mono" themeColor="textSecondary">
            THEN {after.start}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.flex}>
            {titleOf(after)}
          </ThemedText>
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.two + 2,
    padding: Spacing.three + 2,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  after: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.two + 2,
    borderTopWidth: 1,
  },
  flex: {
    flex: 1,
  },
});
