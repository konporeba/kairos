import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { ProgressRing } from '@/components/progress-ring';
import { SectionHeader } from '@/components/section-header';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { type HabitView, useHabits } from '@/hooks/use-habits';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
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
  const shadows = useShadows();
  const { habit } = view;
  const target = targetOn(habit, day);
  const counted = target > 1;
  const done = count >= target;
  const progress = progressOf(view);
  const press = () => onSet(habit.id, day, counted ? Math.min(MAX_COUNT, count + 1) : done ? 0 : 1);
  const fraction = counted ? Math.min(1, count / target) : done ? 1 : 0;
  return (
    <Pressable
      role={counted ? 'button' : 'checkbox'}
      aria-checked={counted ? undefined : done}
      accessibilityLabel={`${habit.name}${counted ? `, ${count} of ${target}` : ''}${done ? ', done' : ''}`}
      accessibilityHint={counted ? 'Adds one; a long press removes one' : done ? 'Undoes today’s check-in' : 'Checks in for today'}
      onPress={press}
      onLongPress={counted && count > 0 ? () => onSet(habit.id, day, count - 1) : undefined}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: done ? theme.accentSoft : theme.backgroundElement,
          borderColor: done ? 'transparent' : theme.border,
          boxShadow: done ? undefined : shadows.card,
        },
        pressed && styles.pressed,
      ]}>
      <ProgressRing progress={fraction} size={34} stroke={4} track={done ? theme.backgroundElement : undefined}>
        {done ? (
          <Icon name="check" size={16} color={theme.accent} strokeWidth={3} />
        ) : counted ? (
          <Icon name="plus" size={15} color={theme.textSecondary} strokeWidth={2.4} />
        ) : null}
      </ProgressRing>
      <View style={styles.chipText}>
        <ThemedText type="smallBold" numberOfLines={1} style={{ color: theme.text }}>
          {habit.name}
        </ThemedText>
        <ThemedText type="caption" numberOfLines={1} style={{ color: done ? theme.accent : theme.textSecondary }}>
          {[progress, streakLabel(view.streak)].filter(Boolean).join(' · ') || (done ? 'Done today' : 'Tap to check in')}
        </ThemedText>
      </View>
    </Pressable>
  );
}

/** Today's habits (S-24): a row of chips, hidden when there are no habits. */
export function HabitStrip({ now }: { now: Date }) {
  const { setHabitCount } = useTasks();
  const habits = useHabits(now);
  if (habits.active.length === 0) return null;
  const set = (habitId: string, day: string, count: number) => void setHabitCount(habitId, day, count);
  return (
    <View style={styles.strip}>
      <SectionHeader
        title="Habits"
        icon="sprout"
        count={habits.due.length > 0 ? `${habits.due.filter((v) => (v.today?.count ?? 0) >= targetOn(v.habit, habits.today)).length}/${habits.due.length}` : undefined}
        right={<Button label="All habits" size="sm" variant="ghost" iconRight="chevronRight" role="link" onPress={() => router.push('/habits' as never)} />}
      />
      {habits.due.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {habits.dayOff ? 'Day off — habits are paused today' : 'Nothing due today'}
        </ThemedText>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.chips}>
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
    gap: Spacing.two,
  },
  // The row scrolls under the screen's side padding, to the screen's edges.
  bleed: {
    marginHorizontal: -20,
  },
  chips: {
    gap: Spacing.two,
    paddingVertical: 2,
    paddingHorizontal: 20,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingVertical: Spacing.two + 2,
    paddingLeft: Spacing.two + 2,
    paddingRight: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
    width: 196,
  },
  chipText: {
    flex: 1,
    gap: 1,
  },
  pressed: {
    transform: [{ scale: 0.97 }],
  },
});
