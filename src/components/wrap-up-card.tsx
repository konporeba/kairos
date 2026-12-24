import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { MoveTo } from '@/components/move-to';
import { NoticeCard } from '@/components/notice-card';
import { Pill } from '@/components/pill';
import { TaskGroup } from '@/components/task-group';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import type { DayPlan } from '@/lib/day-plans';
import { ifClosedLabel, type StreakNow, wrappedUp, wrapUpLists } from '@/lib/streak';
import { localDay } from '@/lib/tasks';

/**
 * The end-of-day wrap-up on Today (S-22, FR-030): what got done, what moves to the next work day
 * and what stays, and what today means for the streak. Each task to move can be done or moved
 * elsewhere first; "Approve wrap-up" then moves the rest in one tap: the server gives a dated
 * task the next work day as its due date (one postponement) and an undated one that start date.
 * Skipping is safe: the overnight jobs make the same moves. After approval it shrinks to one line.
 */
export function WrapUpCard({
  now,
  streak,
  stored,
  onClose,
  onApproved,
}: {
  now: Date;
  streak: StreakNow;
  stored: DayPlan | null;
  /** Shown when the card was opened on purpose (link or push) and can be put away. */
  onClose?: () => void;
  /** After a successful approve. */
  onApproved?: () => void;
}) {
  const theme = useTheme();
  const { tasks, settings, saveDayPlan } = useTasks();
  const [problem, setProblem] = useState<string | null>(null);
  const date = localDay(now);
  const lists = useMemo(() => wrapUpLists(tasks, now, settings.workDays), [tasks, now, settings.workDays]);
  const to = dayLabel(lists.to);

  if (stored?.wrappedAt) {
    const moved = wrappedUp(stored, tasks);
    return (
      <Pill
        mono={false}
        tone="accent"
        icon="checkCircle"
        label={`Wrapped up${moved.count > 0 ? ` · ${moved.count} moved to ${moved.to ? dayLabel(moved.to) : to}` : ''}`}
      />
    );
  }

  async function approve() {
    try {
      await saveDayPlan(date, { wrapped_at: new Date().toISOString(), wrap_moves: lists.moves.map((m) => m.task.id) });
      setProblem(null);
      onApproved?.();
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  return (
    <NoticeCard
      icon="sunset"
      tone="q2"
      role="region"
      title="Wrap up your day"
      body={ifClosedLabel(streak)}
      right={onClose ? <Button label="Not now" size="sm" variant="ghost" onPress={onClose} /> : undefined}>
      <View style={styles.section}>
        <ThemedText type="kicker" themeColor="textSecondary">
          Done today · {lists.done.length}
        </ThemedText>
        {lists.done.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary">
            Nothing yet.
          </ThemedText>
        ) : (
          <View style={styles.chips}>
            {lists.done.map((t) => (
              <Pill key={t.id} label={t.title} icon="check" tone="accent" mono={false} />
            ))}
          </View>
        )}
      </View>

      {lists.moves.length > 0 ? (
        <View style={styles.section}>
          <ThemedText type="kicker" themeColor="textSecondary">
            Moves to {to} · {lists.moves.length}
          </ThemedText>
          <TaskGroup>
            {lists.moves.map(({ task }) => (
              <View key={task.id} style={[styles.move, { borderBottomColor: theme.border }]}>
                <TaskRow task={task} now={now} bare />
                <View style={styles.indent}>
                  <MoveTo task={task} />
                </View>
              </View>
            ))}
          </TaskGroup>
        </View>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Nothing to move.
        </ThemedText>
      )}

      {lists.stays.length > 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Stays on Today: {lists.stays.map((t) => t.title).join(', ')}
        </ThemedText>
      ) : null}

      <Button
        label="Approve wrap-up"
        icon="check"
        variant="primary"
        accessibilityHint={`Moves the listed tasks to ${to}; each dated one counts as a postponement`}
        onPress={() => void approve()}
      />
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  move: {
    borderBottomWidth: 1,
  },
  indent: {
    paddingLeft: 36,
    paddingBottom: Spacing.two + 2,
  },
});
