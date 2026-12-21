import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { MoveTo } from '@/components/move-to';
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
      <ThemedText type="small" themeColor="textSecondary">
        ✓ Wrapped up{moved.count > 0 ? ` · ${moved.count} moved to ${moved.to ? dayLabel(moved.to) : to}` : ''}
      </ThemedText>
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
    <View style={[styles.box, { borderColor: theme.accent }]} accessibilityLabel="Wrap up your day">
      <View style={styles.row}>
        <ThemedText type="smallBold">Wrap up your day</ThemedText>
        {onClose ? (
          <Pressable role="button" onPress={onClose} hitSlop={6}>
            <ThemedText type="small" themeColor="textSecondary">
              Not now
            </ThemedText>
          </Pressable>
        ) : null}
      </View>
      <ThemedText type="small" themeColor={streak.ifClosedNow === 'hit' ? 'textSecondary' : undefined}>
        {ifClosedLabel(streak)}
      </ThemedText>

      <ThemedText type="small" themeColor="textSecondary">
        Done today: {lists.done.length === 0 ? 'nothing yet' : lists.done.map((t) => t.title).join(', ')}
      </ThemedText>

      {lists.moves.length > 0 ? (
        <View style={styles.section}>
          <ThemedText type="smallBold">Moves to {to}</ThemedText>
          {lists.moves.map(({ task }) => (
            <View key={task.id}>
              <TaskRow task={task} now={now} />
              <View style={styles.indent}>
                <MoveTo task={task} />
              </View>
            </View>
          ))}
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

      <Pressable
        role="button"
        accessibilityHint={`Moves the listed tasks to ${to}; each dated one counts as a postponement`}
        onPress={() => void approve()}
        style={[styles.approve, { backgroundColor: theme.accent }]}>
        <ThemedText type="smallBold" style={{ color: theme.onAccent }}>
          Approve wrap-up
        </ThemedText>
      </Pressable>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  section: {
    gap: Spacing.one,
  },
  indent: {
    paddingLeft: Spacing.five,
    paddingBottom: Spacing.one,
  },
  approve: {
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
});
