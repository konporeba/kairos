import { useTasks } from '@/hooks/use-tasks';
import type { EstimateLookup } from '@/lib/day-plan';
import { buildEstimateIndex, estimateLookup } from '@/lib/estimates';
import type { Task } from '@/lib/tasks';
import type { TimeEntry } from '@/lib/time-entries';

// One lookup per (tasks, entries) pair, shared by every screen that plans (Today, the week plan,
// the calendar, the task screen), like the task index in use-tasks.ts.
const lookups = new WeakMap<Task[], WeakMap<TimeEntry[], EstimateLookup>>();

function lookupOf(tasks: Task[], entries: TimeEntry[]): EstimateLookup {
  let byEntries = lookups.get(tasks);
  if (!byEntries) {
    byEntries = new WeakMap();
    lookups.set(tasks, byEntries);
  }
  let lookup = byEntries.get(entries);
  if (!lookup) {
    lookup = estimateLookup(buildEstimateIndex(tasks, entries));
    byEntries.set(entries, lookup);
  }
  return lookup;
}

/** Learned estimates (S-19) for the planners: one index per change of tasks or time entries. */
export function useEstimates(): EstimateLookup {
  // The whole history: a year of completed tasks with logged time, not just the last week.
  const { taskHistory, timeEntries } = useTasks();
  return lookupOf(taskHistory, timeEntries);
}
