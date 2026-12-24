import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { HabitRow } from '@/components/habit-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { EmptyState } from '@/components/section-header';
import { Spacing } from '@/constants/theme';
import { useHabits } from '@/hooks/use-habits';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { scheduleLabel, streakLabel } from '@/lib/habits';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Every habit (S-24) with its streak and the last 7 days to check in or fill in, then archived ones. */
export default function HabitsScreen() {
  const now = useNow();
  const { loaded, setHabitCount } = useTasks();
  const habits = useHabits(now);
  const [showArchived, setShowArchived] = useState(false);
  const set = (habitId: string, day: string, count: number) => void setHabitCount(habitId, day, count);

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <BackButton label="Back" onPress={goBack} />
          <ScreenTitle kicker="Habits" title="Small steps, every day." marked="every day." />
          {habits.dayOff ? (
            <ThemedText type="small" themeColor="textSecondary">
              Today is a day off: habits are paused and keep their streaks.
            </ThemedText>
          ) : null}
        </View>
      }>
      <Button label="New habit" size="sm" variant="soft" icon="plus" onPress={() => router.push('/habits/new' as never)} />

      {loaded && habits.active.length === 0 ? (
        <EmptyState icon="sprout" title="No habits yet" hint="Track something daily, on chosen days or a few times a week. A missed day uses a freeze, so one bad day keeps your streak." />
      ) : null}

      <View style={styles.list}>
        {habits.active.map((view) => (
          <HabitRow key={view.habit.id} view={view} today={habits.today} countOn={habits.countOn} onSet={set} />
        ))}
      </View>

      {habits.archived.length > 0 ? (
        <View style={styles.section}>
          <Pressable role="button" aria-expanded={showArchived} onPress={() => setShowArchived((v) => !v)}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              {showArchived ? '▾' : '▸'} Archived · {habits.archived.length}
            </ThemedText>
          </Pressable>
          {showArchived
            ? habits.archived.map(({ habit, streak }) => (
                <Pressable key={habit.id} role="link" onPress={() => router.push(`/habits/${habit.id}` as never)}>
                  <ThemedText type="small">{habit.name} ›</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {scheduleLabel(habit.schedules[habit.schedules.length - 1]?.resume ?? null)} · {streakLabel(streak)}
                  </ThemedText>
                </Pressable>
              ))
            : null}
        </View>
      ) : null}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  add: {
    paddingVertical: Spacing.one,
  },
  list: {
    gap: Spacing.two,
    paddingTop: Spacing.two,
  },
  section: {
    gap: Spacing.two,
    paddingTop: Spacing.four,
  },
  empty: {
    gap: Spacing.one,
    marginTop: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
