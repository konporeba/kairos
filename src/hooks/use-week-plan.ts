import { useMemo } from 'react';

import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { buildDayPlan, type DayPlanResult } from '@/lib/day-plan';
import { planFor } from '@/lib/day-plans';
import type { PendingTask } from '@/lib/tasks';
import { localDay } from '@/lib/tasks';
import { buildWeekPlan, type WeekDraft, type WeekPlanResult } from '@/lib/week-plan';

const NO_DRAFT: WeekDraft = {};

/**
 * The week plan (S-09) for the next 7 days, with the screen's draft applied, recomputed on the
 * same inputs as Today. Pass Today's day plan when the caller already has it.
 */
export function useWeekPlan(
  now: Date,
  draft: WeekDraft = NO_DRAFT,
  todayPlan?: DayPlanResult<PendingTask>,
): WeekPlanResult<PendingTask> {
  const { tasks, meetings, dayPlans, settings, weekPlan } = useTasks();
  const estimates = useEstimates();
  const date = localDay(now);
  const storedDay = useMemo(() => planFor(dayPlans, date), [dayPlans, date]);
  const ownPlan = useMemo(
    () => todayPlan ?? buildDayPlan({ tasks, meetings, settings, plan: storedDay, now, estimates }),
    [todayPlan, tasks, meetings, settings, storedDay, now, estimates],
  );
  return useMemo(
    () => buildWeekPlan({ tasks, meetings, settings, today: ownPlan, stored: weekPlan, draft, now, estimates }),
    [tasks, meetings, settings, ownPlan, weekPlan, draft, now, estimates],
  );
}
