import { useMemo } from 'react';

import { useTasks } from '@/hooks/use-tasks';
import type { EstimateLookup } from '@/lib/day-plan';
import { buildEstimateIndex, estimateLookup } from '@/lib/estimates';

/** Learned estimates (S-19) for the planners: one index per change of tasks or time entries. */
export function useEstimates(): EstimateLookup {
  const { tasks, timeEntries } = useTasks();
  return useMemo(() => estimateLookup(buildEstimateIndex(tasks, timeEntries)), [tasks, timeEntries]);
}
