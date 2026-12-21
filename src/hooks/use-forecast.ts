import { useCallback, useMemo } from 'react';

import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { buildDayPlan, type DayPlanResult } from '@/lib/day-plan';
import { planFor } from '@/lib/day-plans';
import { type Forecast, type ForecastInput, forecastLookup } from '@/lib/forecast';
import { localDay, type PendingTask, type Task } from '@/lib/tasks';

/**
 * What the forecasts are computed from, the same as Today and the week plan use. A function, so
 * nothing is prepared until a forecast is asked for; it stays the same until the inputs change.
 * Pass Today's day plan when the caller already has it.
 */
export function useForecastInput(now: Date, todayPlan?: DayPlanResult<PendingTask>): () => ForecastInput<PendingTask> {
  const { tasks, meetings, dayPlans, settings, timeEntries } = useTasks();
  const estimates = useEstimates();
  return useCallback(
    () => ({
      tasks,
      meetings,
      settings,
      dayPlans,
      timeEntries,
      today: todayPlan ?? buildDayPlan({ tasks, meetings, settings, plan: planFor(dayPlans, localDay(now)), now, estimates }),
      now,
      estimates,
    }),
    [tasks, meetings, dayPlans, settings, timeEntries, todayPlan, now, estimates],
  );
}

/** The ready-by forecast (S-20) of any task; each answer is remembered until the inputs change. */
export function useForecast(now: Date, todayPlan?: DayPlanResult<PendingTask>): (task: Task) => Forecast | null {
  const input = useForecastInput(now, todayPlan);
  return useMemo(() => forecastLookup(input), [input]);
}
