import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { FollowUpRow } from '@/components/follow-ups';
import { MoveTo } from '@/components/move-to';
import { StuckDecisions } from '@/components/stuck-decisions';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { stuckTaskIds } from '@/lib/postponements';
import { localDay, type PendingTask } from '@/lib/tasks';
import { lateFollowUps, slippedTasks } from '@/lib/weekly-review';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Step 3 of the weekly review (S-27): open tasks postponed in the week, from the data on the
 * device (so the actions work offline), each with Move to…, Delete (with Undo) and Open; a
 * stuck task (S-21: postponed 3 times or more, not decided on since) gets the stuck decisions
 * in place of Move to… and Delete. Then late follow-ups with their usual actions. A task moved
 * or decided on here leaves the list for this visit (its postponements in the week still stand).
 */
export function WeeklyReviewSlipped({ weekStart, now, followUps }: { weekStart: string; now: Date; followUps: boolean }) {
  const theme = useTheme();
  const { tasks, postponements, settings, remove, restore } = useTasks();
  const [moved, setMoved] = useState<Set<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const slipped = useMemo(
    () => slippedTasks(tasks, postponements, weekStart, settings.timeZone).filter((s) => !moved.has(s.task.id)),
    [tasks, postponements, weekStart, settings.timeZone, moved],
  );
  const stuck = stuckTaskIds(tasks, postponements);
  const late = useMemo(() => (followUps ? lateFollowUps(tasks, localDay(now)) : []), [followUps, tasks, now]);

  async function del(task: PendingTask) {
    try {
      const subtaskIds = await remove(task.id);
      const n = subtaskIds.length;
      setProblem(null);
      showUndo(`Deleted "${task.title}"${n ? ` and ${plural(n, 'subtask')}` : ''}`, () => void restore(task.id, subtaskIds));
    } catch {
      setProblem("Couldn't delete on this device. Try again.");
    }
  }

  if (slipped.length === 0 && late.length === 0) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        Nothing slipped.
      </ThemedText>
    );
  }

  const link = (label: string, onPress: () => void, a11y: string) => (
    <Pressable role="button" hitSlop={6} accessibilityLabel={a11y} onPress={onPress}>
      <ThemedText type="small" style={{ color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <View style={styles.wrap}>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      {slipped.length > 0 ? (
        <View style={styles.section}>
          <ThemedText type="smallBold">Postponed this week</ThemedText>
          {slipped.map(({ task, count, days }) => (
            <View key={task.id}>
              <TaskRow task={task} now={now} />
              <View style={styles.meta}>
                <ThemedText type="small" themeColor="textSecondary">
                  Postponed {count}× · {plural(days, 'day')} slipped
                </ThemedText>
              </View>
              {stuck.has(task.id) ? (
                <View style={styles.stuck}>
                  <StuckDecisions task={task} variant="card" onDone={() => setMoved((m) => new Set(m).add(task.id))} />
                  {link('Open', () => router.push({ pathname: '/task/[id]', params: { id: task.id } }), `Open: ${task.title}`)}
                </View>
              ) : (
                <View style={styles.actions}>
                  <MoveTo task={task} onMoved={() => setMoved((m) => new Set(m).add(task.id))} />
                  {link('Delete', () => void del(task), `Delete: ${task.title}`)}
                  {link('Open', () => router.push({ pathname: '/task/[id]', params: { id: task.id } }), `Open: ${task.title}`)}
                </View>
              )}
            </View>
          ))}
        </View>
      ) : null}
      {late.length > 0 ? (
        <View style={styles.section}>
          <ThemedText type="smallBold">Follow-ups late</ThemedText>
          {late.map(({ task, daysLate }) => (
            <FollowUpRow key={task.id} task={task} daysLate={daysLate} now={now} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.three,
  },
  section: {
    gap: Spacing.two,
  },
  meta: {
    paddingLeft: Spacing.five,
  },
  stuck: {
    gap: Spacing.two,
    paddingLeft: Spacing.five,
    paddingTop: Spacing.one,
    paddingBottom: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingLeft: Spacing.five,
    paddingTop: Spacing.one,
    paddingBottom: Spacing.two,
  },
});
