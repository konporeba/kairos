import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { type HabitView, useHabits } from '@/hooks/use-habits';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { MAX_COUNT, streakLabel, targetOn } from '@/lib/habits';

/** Today's count line for a chip: "3/8", or the week's "2/3 wk". */
function progressOf({ today }: HabitView): string | null {
  if (!today) return null;
  const day = today.target > 1 ? `${today.count}/${today.target}` : null;
  if (today.kind === 'week') {
    const week = `${today.week.done}/${today.week.quota} wk`;
    return day ? `${day} · ${week}` : week;
  }
  return day;
}

/**
 * One habit on Today: a single tap checks it in (or undoes it); a counted habit adds one per tap
 * and removes one on a long press.
 */
export function HabitChip({ view, day, count, onSet }: { view: HabitView; day: string; count: number; onSet: (habitId: string, day: string, count: number) => void }) {
  const theme = useTheme();
  const { habit } = view;
  const target = targetOn(habit, day);
  const counted = target > 1;
  const done = count >= target;
  const progress = progressOf(view);
  const press = () => onSet(habit.id, day, counted ? Math.min(MAX_COUNT, count + 1) : done ? 0 : 1);
  return (
    <Pressable
      role={counted ? 'button' : 'checkbox'}
      aria-checked={counted ? undefined : done}
      accessibilityLabel={`${habit.name}${counted ? `, ${count} of ${target}` : ''}${done ? ', done' : ''}`}
      accessibilityHint={counted ? 'Adds one; a long press removes one' : done ? 'Undoes today’s check-in' : 'Checks in for today'}
      onPress={press}
      onLongPress={counted && count > 0 ? () => onSet(habit.id, day, count - 1) : undefined}
      style={[styles.chip, { backgroundColor: done ? theme.accent : theme.backgroundElement }]}>
      <ThemedText type="smallBold" numberOfLines={1} style={{ color: done ? theme.onAccent : theme.text }}>
        {done ? '✓ ' : counted ? '+ ' : '○ '}
        {habit.name}
      </ThemedText>
      <ThemedText type="small" numberOfLines={1} style={{ color: done ? theme.onAccent : theme.textSecondary }}>
        {[progress, streakLabel(view.streak)].filter(Boolean).join(' · ')}
      </ThemedText>
    </Pressable>
  );
}

/** Today's habits (S-24): a row of chips, hidden when there are no habits. */
export function HabitStrip({ now }: { now: Date }) {
  const theme = useTheme();
  const { setHabitCount } = useTasks();
  const habits = useHabits(now);
  if (habits.active.length === 0) return null;
  const set = (habitId: string, day: string, count: number) => void setHabitCount(habitId, day, count);
  return (
    <View style={styles.strip}>
      <View style={styles.top}>
        <ThemedText type="smallBold">Habits</ThemedText>
        <Pressable role="link" hitSlop={8} onPress={() => router.push('/habits' as never)}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            All habits ›
          </ThemedText>
        </Pressable>
      </View>
      {habits.due.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {habits.dayOff ? 'Day off — habits are paused today' : 'Nothing due today'}
        </ThemedText>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {habits.due.map((view) => (
            <HabitChip key={view.habit.id} view={view} day={habits.today} count={view.today?.count ?? 0} onSet={set} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: Spacing.one,
  },
  top: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  chips: {
    gap: Spacing.two,
  },
  chip: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
    maxWidth: 180,
  },
});
