import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { HabitForm } from '@/components/habit-form';
import { HabitRow } from '@/components/habit-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { showUndo } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Card } from '@/components/card';
import { type IconName } from '@/components/icon';
import { Pill, type PillTone } from '@/components/pill';
import { SectionHeader } from '@/components/section-header';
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

const OUTCOME: Record<HabitOutcome, { label: string; icon: IconName; tone: PillTone }> = {
  hit: { label: 'Done', icon: 'check', tone: 'accent' },
  freeze: { label: 'Freeze used', icon: 'snowflake', tone: 'neutral' },
  miss: { label: 'Missed', icon: 'x', tone: 'danger' },
  skip: { label: 'Not due', icon: 'minus', tone: 'outline' },
};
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
        <BackButton label="Back to Habits" onPress={goBack} />
        {habit && !editing ? (
          <Button label="Edit" size="sm" variant="ghost" icon="pencil" onPress={() => setEditing(true)} />
        ) : null}
      </View>
      <ScreenTitle kicker="Habit" title={creating ? 'New habit' : (habit?.name ?? 'Habit')} />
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
          <HabitRow view={view} today={habits.today} countOn={habits.countOn} onSet={set} linked={false} />
          {archived ? (
            <ThemedText type="small" themeColor="textSecondary">
              Archived: hidden from Today. Past days stay as they were.
            </ThemedText>
          ) : null}
          <View style={styles.buttons}>
            <Button
              label={archived ? 'Bring back' : 'Archive'}
              icon={archived ? 'redo' : 'download'}
              size="sm"
              variant="secondary"
              onPress={() => void setHabitArchived(view.habit.id, !archived)}
            />
            <Button label="Delete habit" icon="trash" size="sm" variant="danger" onPress={() => void remove()} />
          </View>
        </View>
      ) : null}

      {view && !editing && history.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader title="Recent" icon="clock" count={history.length} />
          <Card padded={false} style={styles.group}>
            {history.map((p, i) => {
              const o = OUTCOME[p.outcome];
              return (
                <View
                  key={`${p.unit}-${p.start}`}
                  style={[styles.historyRow, { borderBottomColor: i === history.length - 1 ? 'transparent' : theme.border }]}>
                  <ThemedText type="small" style={styles.grow}>
                    {periodLabel(p, now)}
                  </ThemedText>
                  <Pill label={o.label} icon={o.icon} tone={o.tone} mono={false} />
                </View>
              );
            })}
          </Card>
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
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderBottomWidth: 1,
  },
  group: {
    overflow: 'hidden',
    gap: 0,
  },
  grow: {
    flex: 1,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
