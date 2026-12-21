import { useMemo } from 'react';

import { useTasks } from '@/hooks/use-tasks';
import { planFor } from '@/lib/day-plans';
import { dayKind, dayProgress, streakNow, type StreakNow } from '@/lib/streak';
import { localDay } from '@/lib/tasks';

/** The plan streak (closed days, S-22) and today's live standing against the approved plan. */
export function useStreak(now: Date): StreakNow & { date: string; workDay: boolean; dayOff: boolean } {
  const { tasks, dayPlans, planDays, settings } = useTasks();
  const date = localDay(now);
  const plan = useMemo(() => planFor(dayPlans, date), [dayPlans, date]);
  return useMemo(() => {
    const kind = dayKind(date, settings, plan);
    return { ...streakNow(planDays, dayProgress({ plan, tasks, date }), kind), date, ...kind };
  }, [planDays, plan, tasks, date, settings]);
}
