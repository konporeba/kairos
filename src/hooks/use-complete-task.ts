import { router } from 'expo-router';

import { PICK_MS, showActions, showUndo, type ToastAction } from '@/components/undo-toast';
import { useTasks } from '@/hooks/use-tasks';
import { dayLabel } from '@/lib/calendar-import';
import type { CompleteResult } from '@/lib/sync-engine';
import type { PendingTask } from '@/lib/tasks';
import { timePicks as picksFor } from '@/lib/time-picks';

/** "Done · next on Thu 17 Dec" for a repeating task, "Done · that was the last one" when it ended. */
export function doneMessage(result: CompleteResult): string {
  if (result.spawnedId && result.nextDue) return `Done · next on ${dayLabel(result.nextDue)}`;
  if (result.ended) return 'Done · that was the last one';
  return 'Done';
}

/**
 * "How long did this take?" quick picks for a completion (S-19; see time-picks.ts): each logs
 * the owner's answer, "Other" opens the task's "Time spent". Ignoring them writes nothing: the
 * timer total stays the task's actual time.
 */
export function timePicks(
  taskId: string,
  result: CompleteResult,
  logTime: (taskId: string, minutes: number) => Promise<boolean>,
): ToastAction[] {
  return picksFor(
    result,
    (minutes) => void logTime(taskId, minutes),
    () => router.push({ pathname: '/task/[id]', params: { id: taskId, focus: 'time' } }),
  );
}

/**
 * Completes or reopens a task. Completing a repeating task creates its next copy and says when it
 * is due, with Undo (removes the copy and its subtasks, then reopens the task). Completing a task
 * with open subtasks completes just the task, then asks whether to complete those too
 * ("Complete all"), with the same Undo. A task with timer time also gets the "how long?" picks.
 */
export function useCompleteTask() {
  const { complete, update, remove, subtasks, logTime } = useTasks();
  return async (task: PendingTask, done: boolean) => {
    const result = await complete(task.id, done);
    if (!done) return;
    // Undo restores the board column the task was in (reopening elsewhere puts it in To do).
    const undo = () =>
      void (async () => {
        if (result.spawnedId) await remove(result.spawnedId);
        await update(task.id, { completed_at: null, board_status: task.boardStatus });
      })();
    const message = doneMessage(result);
    const picks = timePicks(task.id, result, logTime);
    const ask = picks.length > 0 ? ' · how long did it take?' : '';
    const open = subtasks(task.id).filter((t) => t.completedAt === null);
    if (open.length === 0) {
      if (picks.length > 0) showActions(`${message}${ask}`, [...picks, { label: 'Undo', run: undo }], PICK_MS);
      else if (message !== 'Done') showUndo(message, undo);
      return;
    }
    const n = open.length;
    showActions(
      `${message} · also complete ${n} open ${n === 1 ? 'subtask' : 'subtasks'}?${ask}`,
      [
        ...picks,
        {
          label: 'Complete all',
          run: () => {
            void (async () => {
              for (const t of open) await complete(t.id, true);
            })();
          },
        },
        { label: 'Undo', run: undo },
      ],
      picks.length > 0 ? PICK_MS : undefined,
    );
  };
}
