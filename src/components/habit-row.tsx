import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import type { HabitView } from '@/hooks/use-habits';
import { useTheme } from '@/hooks/use-theme';
import { checkinWindow, isoWeekday, MAX_COUNT, scheduleLabel, scheduleOn, streakLabel, targetOn } from '@/lib/habits';

const WEEKDAY = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/**
 * A habit on the Habits screen (S-24): its schedule, streak and freezes, and the days a check-in
 * can still be changed (today and 7 back). A one-tap habit toggles a day; a counted one opens a
 * stepper for it.
 */
export function HabitRow({
  view,
  today,
  countOn,
  onSet,
}: {
  view: HabitView;
  today: string;
  countOn: (habitId: string, day: string) => number;
  onSet: (habitId: string, day: string, count: number) => void;
}) {
  const theme = useTheme();
  const { habit, streak } = view;
  const [picked, setPicked] = useState<string | null>(null);
  const days = checkinWindow(habit, today);
  // Each day is done against the target in force on it; a target above 1 on any shown day counts.
  const counted = targetOn(habit, today) > 1 || days.some((d) => targetOn(habit, d) > 1);
  const pickedCount = picked ? countOn(habit.id, picked) : 0;

  const tap = (day: string) => {
    if (counted) setPicked((p) => (p === day ? null : day));
    else onSet(habit.id, day, countOn(habit.id, day) >= 1 ? 0 : 1);
  };

  return (
    <ThemedView type="backgroundElement" style={styles.row}>
      <Pressable role="link" accessibilityHint="Opens the habit to edit it" onPress={() => router.push(`/habits/${habit.id}` as never)}>
        <ThemedText type="smallBold">{habit.name} ›</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {[
            scheduleLabel(scheduleOn(habit, today)),
            targetOn(habit, today) > 1 ? `${targetOn(habit, today)} a day` : null,
            streakLabel(streak),
            `❄ ${streak.freezes}`,
            habit.reminderTime ? `⏰ ${habit.reminderTime}` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </ThemedText>
      </Pressable>
      <View style={styles.days} accessibilityLabel={`${habit.name}: the last ${days.length} days`}>
        {days.map((day) => {
          const count = countOn(habit.id, day);
          const target = targetOn(habit, day);
          const done = count >= target;
          const selected = picked === day;
          return (
            <Pressable
              key={day}
              role={counted ? 'button' : 'checkbox'}
              aria-checked={counted ? undefined : done}
              accessibilityLabel={`${day}${day === today ? ' (today)' : ''}: ${counted ? `${count} of ${target}` : done ? 'done' : 'not done'}`}
              onPress={() => tap(day)}
              style={[
                styles.day,
                { backgroundColor: done ? theme.accent : theme.background, borderColor: selected || day === today ? theme.accent : theme.backgroundSelected },
              ]}>
              <ThemedText type="small" style={{ color: done ? theme.onAccent : theme.textSecondary }}>
                {WEEKDAY[isoWeekday(day) - 1]}
              </ThemedText>
              <ThemedText type="smallBold" style={{ color: done ? theme.onAccent : theme.text }}>
                {counted ? count : done ? '✓' : Number(day.slice(8))}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>
      {counted && picked ? (
        <View style={styles.stepper}>
          <ThemedText type="small" themeColor="textSecondary">
            {picked === today ? 'Today' : picked}
          </ThemedText>
          <Pressable role="button" accessibilityLabel="One less" hitSlop={8} disabled={pickedCount === 0} onPress={() => onSet(habit.id, picked, pickedCount - 1)}>
            <ThemedText type="smallBold" style={{ color: pickedCount === 0 ? theme.textSecondary : theme.accent }}>
              −
            </ThemedText>
          </Pressable>
          <ThemedText type="smallBold">
            {pickedCount}/{targetOn(habit, picked)}
          </ThemedText>
          <Pressable
            role="button"
            accessibilityLabel="One more"
            hitSlop={8}
            disabled={pickedCount >= MAX_COUNT}
            onPress={() => onSet(habit.id, picked, pickedCount + 1)}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              +
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  days: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  day: {
    alignItems: 'center',
    minWidth: 34,
    paddingVertical: Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
});
