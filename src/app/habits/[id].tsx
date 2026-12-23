import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { HabitForm } from '@/components/habit-form';
import { HabitRow } from '@/components/habit-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useHabits } from '@/hooks/use-habits';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type HabitOutcome, type HabitPeriod, isArchived } from '@/lib/habits';
import { formatDay } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/habits' as never);
}

const OUTCOME: Record<HabitOutcome, string> = { hit: '✓ Done', freeze: '❄ Freeze used', miss: '✗ Missed', skip: '– Not due' };
const HISTORY = 21;

function periodLabel(p: HabitPeriod, now: Date): string {
  return p.unit === 'week' ? `Week of ${formatDay(p.start, null, now)}` : formatDay(p.start, null, now);
}

/** One habit (S-24): edit it, its recent days and outcomes, archive or delete. `new` creates one. */
export default function HabitScreen() {
  const theme = useTheme();
  const now = useNow();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { habits: rows, loaded, setHabitCount, setHabitArchived, setHabitDeleted } = useTasks();
  const habits = useHabits(now);
  const creating = id === 'new';
  const habit = creating ? null : (rows.find((h) => h.id === id && !h.deletedAt) ?? null);
  const view = habit ? [...habits.active, ...habits.archived].find((v) => v.habit.id === habit.id) : undefined;
  const [editing, setEditing] = useState(creating);
  const set = (habitId: string, day: string, count: number) => void setHabitCount(habitId, day, count);

  async function remove() {
    if (!habit) return;
    await setHabitDeleted(habit.id, true);
    showUndo(`Deleted habit "${habit.name}"`, () => void setHabitDeleted(habit.id, false));
    goBack();
  }

  const header = (
    <View style={styles.header}>
      <View style={styles.topRow}>
        <Pressable role="link" onPress={goBack}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            ‹ Habits
          </ThemedText>
        </Pressable>
        {habit && !editing ? (
          <Pressable role="button" onPress={() => setEditing(true)}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Edit
            </ThemedText>
          </Pressable>
        ) : null}
      </View>
      <ThemedText type="subtitle">{creating ? 'New habit' : (habit?.name ?? 'Habit')}</ThemedText>
    </View>
  );

  if (!creating && !habit) {
    return (
      <TaskScreen header={header}>
        <ThemedText type="small" themeColor="textSecondary">
          {loaded ? 'This habit was deleted.' : 'Loading…'}
        </ThemedText>
      </TaskScreen>
    );
  }

  const archived = habit ? isArchived(habit) : false;
  const history = view ? [...view.streak.history].reverse().slice(0, HISTORY) : [];

  return (
    <TaskScreen header={header}>
      {editing ? (
        <HabitForm
          key={habit?.id ?? 'new'}
          habit={habit}
          today={habits.today}
          onDone={(saved) => {
            if (creating) {
              if (saved) router.replace(`/habits/${saved}` as never);
              else goBack();
            } else setEditing(false);
          }}
        />
      ) : null}

      {view && !editing ? (
        <View style={styles.section}>
          <HabitRow view={view} today={habits.today} countOn={habits.countOn} onSet={set} />
          {archived ? (
            <ThemedText type="small" themeColor="textSecondary">
              Archived: hidden from Today. Past days stay as they were.
            </ThemedText>
          ) : null}
          <View style={choiceStyles.choices}>
            <Choice label={archived ? 'Bring back' : 'Archive'} selected={false} onPress={() => void setHabitArchived(view.habit.id, !archived)} />
            <Choice label="Delete habit" selected={false} onPress={() => void remove()} />
          </View>
        </View>
      ) : null}

      {view && !editing && history.length > 0 ? (
        <View style={styles.section}>
          <ThemedText type="smallBold">Recent</ThemedText>
          {history.map((p) => (
            <View key={`${p.unit}-${p.start}`} style={styles.historyRow}>
              <ThemedText type="small">{periodLabel(p, now)}</ThemedText>
              <ThemedText type="small" themeColor={p.outcome === 'hit' ? undefined : 'textSecondary'} style={p.outcome === 'miss' ? { color: theme.accent } : undefined}>
                {OUTCOME[p.outcome]}
              </ThemedText>
            </View>
          ))}
        </View>
      ) : null}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  section: {
    gap: Spacing.two,
    paddingTop: Spacing.three,
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
});
