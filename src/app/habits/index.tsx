import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { HabitRow } from '@/components/habit-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useHabits } from '@/hooks/use-habits';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { scheduleLabel, streakLabel } from '@/lib/habits';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Every habit (S-24) with its streak and the last 7 days to check in or fill in, then archived ones. */
export default function HabitsScreen() {
  const theme = useTheme();
  const now = useNow();
  const { loaded, setHabitCount } = useTasks();
  const habits = useHabits(now);
  const [showArchived, setShowArchived] = useState(false);
  const set = (habitId: string, day: string, count: number) => void setHabitCount(habitId, day, count);

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <Pressable role="link" onPress={goBack}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              ‹ Back
            </ThemedText>
          </Pressable>
          <ThemedText type="subtitle">Habits</ThemedText>
          {habits.dayOff ? (
            <ThemedText type="small" themeColor="textSecondary">
              Today is a day off: habits are paused and keep their streaks.
            </ThemedText>
          ) : null}
        </View>
      }>
      <Pressable role="button" hitSlop={8} onPress={() => router.push('/habits/new' as never)} style={styles.add}>
        <ThemedText type="small" style={{ color: theme.accent }}>
          + New habit
        </ThemedText>
      </Pressable>

      {loaded && habits.active.length === 0 ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">No habits yet</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Track something daily, on chosen days or a few times a week. A missed day uses a freeze, so one bad day keeps
            your streak.
          </ThemedText>
        </ThemedView>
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
