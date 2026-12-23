import { useMemo } from 'react';

import { useTasks } from '@/hooks/use-tasks';
import {
  activeHabits,
  archivedHabits,
  daysOff,
  type Habit,
  type HabitStreak,
  habitStreak,
  type TodayHabit,
  todayHabit,
} from '@/lib/habits';
import type { Pending } from '@/lib/sync-model';
import { localDay } from '@/lib/tasks';

export type HabitView = { habit: Pending<Habit>; streak: HabitStreak; today: TodayHabit | null };

/**
 * Habits (S-24) as of `now`: active ones in order and archived ones, each with its streak and
 * today's standing; today's days off; and the counts by habit and day for the back-fill row.
 */
export function useHabits(now: Date) {
  const { habits, habitCheckins, dayPlans, planDays } = useTasks();
  const today = localDay(now);
  const off = useMemo(() => daysOff({ dayPlans, planDays }), [dayPlans, planDays]);
  return useMemo(() => {
    const view = (habit: Pending<Habit>): HabitView => ({
      habit,
      streak: habitStreak(habit, habitCheckins, today, off),
      today: todayHabit(habit, habitCheckins, today, off),
    });
    const active = activeHabits(habits).map(view);
    return {
      today,
      dayOff: off.has(today),
      active,
      archived: archivedHabits(habits).map(view),
      /** Active habits that belong on Today. */
      due: active.filter((h) => h.today?.due),
      countOn: (habitId: string, day: string) => habitCheckins.find((c) => c.habitId === habitId && c.day === day)?.count ?? 0,
    };
  }, [habits, habitCheckins, today, off]);
}
