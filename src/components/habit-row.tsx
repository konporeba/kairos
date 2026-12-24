import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { IconButton } from '@/components/button';
import { Icon } from '@/components/icon';
import { Pill } from '@/components/pill';
import { Spacing } from '@/constants/theme';
import type { HabitView } from '@/hooks/use-habits';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { checkinWindow, isoWeekday, MAX_COUNT, scheduleLabel, scheduleOn, targetOn } from '@/lib/habits';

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
  linked = true,
}: {
  /** False on the habit's own screen: the header does not open the habit again. */
  linked?: boolean;
  view: HabitView;
  today: string;
  countOn: (habitId: string, day: string) => number;
  onSet: (habitId: string, day: string, count: number) => void;
}) {
  const theme = useTheme();
  const shadows = useShadows();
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
    <ThemedView type="backgroundElement" style={[styles.row, { borderColor: theme.border, boxShadow: shadows.card }]}>
      <Pressable
        role={linked ? 'link' : undefined}
        accessibilityHint={linked ? 'Opens the habit to edit it' : undefined}
        disabled={!linked}
        onPress={() => router.push(`/habits/${habit.id}` as never)}
        style={styles.head}>
        <View style={styles.title}>
          {linked ? (
            <View style={styles.nameRow}>
              <ThemedText type="headline" numberOfLines={1} style={styles.shrink}>
                {habit.name}
              </ThemedText>
              <Icon name="chevronRight" size={16} color="textSecondary" />
            </View>
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            {[
              scheduleLabel(scheduleOn(habit, today)),
              targetOn(habit, today) > 1 ? `${targetOn(habit, today)} a day` : null,
              habit.reminderTime ? `reminder ${habit.reminderTime}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </ThemedText>
        </View>
        <View style={styles.stats}>
          <Pill
            icon="flame"
            label={streak.unit === 'week' ? `${streak.streak} wk` : String(streak.streak)}
            tone={streak.streak > 0 ? 'warning' : 'neutral'}
            accessibilityLabel={`Streak: ${streak.streak} ${streak.unit === 'week' ? 'weeks' : 'days'}`}
          />
          <Pill icon="snowflake" label={String(streak.freezes)} accessibilityLabel={`${streak.freezes} freezes left`} />
        </View>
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
                { backgroundColor: done ? theme.accent : theme.backgroundSelected, borderColor: selected || day === today ? theme.accent : 'transparent' },
              ]}>
              <ThemedText type="small" style={{ color: done ? theme.onAccent : theme.textSecondary }}>
                {WEEKDAY[isoWeekday(day) - 1]}
              </ThemedText>
              {!counted && done ? (
                <Icon name="check" size={16} color="onAccent" />
              ) : (
                <ThemedText type="smallBold" style={{ color: done ? theme.onAccent : theme.text }}>
                  {counted ? count : Number(day.slice(8))}
                </ThemedText>
              )}
            </Pressable>
          );
        })}
      </View>
      {counted && picked ? (
        <View style={styles.stepper}>
          <ThemedText type="small" themeColor="textSecondary">
            {picked === today ? 'Today' : picked}
          </ThemedText>
          <IconButton icon="minus" size="sm" variant="outline" accessibilityLabel="One less" disabled={pickedCount === 0} onPress={() => onSet(habit.id, picked, pickedCount - 1)} />
          <ThemedText type="smallBold">
            {pickedCount}/{targetOn(habit, picked)}
          </ThemedText>
          <IconButton icon="plus" size="sm" variant="accent" accessibilityLabel="One more" disabled={pickedCount >= MAX_COUNT} onPress={() => onSet(habit.id, picked, pickedCount + 1)} />
        </View>
      ) : null}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: 18,
    borderWidth: 1,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  title: {
    flex: 1,
    gap: 2,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  shrink: {
    flexShrink: 1,
  },
  stats: {
    flexDirection: 'row',
    gap: Spacing.one,
  },
  days: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  day: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minWidth: 34,
    maxWidth: 56,
    height: 52,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
});
