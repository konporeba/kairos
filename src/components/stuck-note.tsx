import { StuckDecisions } from '@/components/stuck-decisions';
import { useTasks } from '@/hooks/use-tasks';
import { stuckTaskIds } from '@/lib/postponements';
import type { PendingTask } from '@/lib/tasks';

/**
 * Under a task on Today and in the day plan (S-21): "Stuck · decide" when it was postponed 3
 * times or more and not decided on since; the choices open in place. Nothing for any other task.
 * The stuck set is worked out once per task and postponement list, not per row.
 */
export function StuckNote({ task }: { task: PendingTask }) {
  const { tasks, postponements } = useTasks();
  if (!stuckTaskIds(tasks, postponements).has(task.id)) return null;
  return <StuckDecisions task={task} variant="compact" />;
}
