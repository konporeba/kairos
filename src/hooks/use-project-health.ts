import { useMemo } from 'react';

import { useForecastInput } from '@/hooks/use-forecast';
import { useTasks } from '@/hooks/use-tasks';
import type { DayPlanResult } from '@/lib/day-plan';
import { type Project, type ProjectHealth, projectHealthLookup } from '@/lib/projects';
import type { PendingTask } from '@/lib/tasks';

/**
 * The health (S-25) of any project, on the inputs the ready-by forecast uses. Each answer is
 * remembered until they change. Pass Today's day plan when the caller already has it.
 */
export function useProjectHealth(now: Date, todayPlan?: DayPlanResult<PendingTask>): (project: Project) => ProjectHealth | null {
  const { tasks, projects, settings } = useTasks();
  const input = useForecastInput(now, todayPlan);
  return useMemo(() => projectHealthLookup({ tasks, projects, now, settings }, input), [tasks, projects, now, settings, input]);
}
