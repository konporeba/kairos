import { showActions } from '@/components/undo-toast';
import { useTasks } from '@/hooks/use-tasks';
import type { PendingTask } from '@/lib/tasks';

/**
 * Completes or reopens a task. Completing a task with open subtasks completes just the task, then
 * asks whether to complete those too ("Complete all"), with Undo for the task itself.
 */
export function useCompleteTask() {
  const { complete, update, subtasks } = useTasks();
  return async (task: PendingTask, done: boolean) => {
    await complete(task.id, done);
    if (!done) return;
    const open = subtasks(task.id).filter((t) => t.completedAt === null);
    if (open.length === 0) return;
    const n = open.length;
    showActions(`Done · also complete ${n} open ${n === 1 ? 'subtask' : 'subtasks'}?`, [
      {
        label: 'Complete all',
        run: () => {
          void (async () => {
            for (const t of open) await complete(t.id, true);
          })();
        },
      },
      // Undo restores the board column the task was in (reopening elsewhere puts it in To do).
      { label: 'Undo', run: () => void update(task.id, { completed_at: null, board_status: task.boardStatus }) },
    ]);
  };
}
