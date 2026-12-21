import { useMemo } from 'react';

import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { buildDayPlan, type DayPlanResult } from '@/lib/day-plan';
import { planFor } from '@/lib/day-plans';
import { type Forecast, forecastLookup } from '@/lib/forecast';
import { localDay, type PendingTask, type Task } from '@/lib/tasks';

/**
 * The ready-by forecast (S-20) of any task, on the same inputs as Today and the week plan. Nothing
 * is computed until a task is asked for, and each answer is remembered until the inputs change.
 * Pass Today's day plan when the caller already has it.
 */
export function useForecast(now: Date, todayPlan?: DayPlanResult<PendingTask>): (task: Task) => Forecast | null {
  const { tasks, meetings, dayPlans, settings, timeEntries } = useTasks();
  const estimates = useEstimates();
  return useMemo(
    () =>
      forecastLookup(() => ({
        tasks,
        meetings,
        settings,
        dayPlans,
        timeEntries,
        today: todayPlan ?? buildDayPlan({ tasks, meetings, settings, plan: planFor(dayPlans, localDay(now)), now, estimates }),
        now,
        estimates,
      })),
    [tasks, meetings, dayPlans, settings, timeEntries, todayPlan, now, estimates],
  );
}
