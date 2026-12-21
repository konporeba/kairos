// "How long did this take?" quick picks for a completion (S-19). Pure, so it is testable; the
// completion toast wires the actions (use-complete-task.ts).
import { shortMinutes } from '@/lib/time-entries';

/** Quick answers besides the timer total. */
export const QUICK_MINUTES = [15, 30, 60, 120];

export type TimePick = { label: string; run: () => void };

/**
 * Offered only when the task has timer time: the timer total first ("25m (timer)", or
 * "(capped)" when the run passed 4 hours), then 15m · 30m · 1h · 2h, each logged as the
 * owner's answer, then "Other" (opens the task's "Time spent"). None without timer time.
 */
export function timePicks(
  result: { timerMinutes?: number; timerCapped?: boolean },
  log: (minutes: number) => void,
  other: () => void,
): TimePick[] {
  const total = result.timerMinutes;
  if (!total) return [];
  return [
    { label: `${shortMinutes(total)} (${result.timerCapped ? 'capped' : 'timer'})`, run: () => log(total) },
    ...QUICK_MINUTES.map((m) => ({ label: shortMinutes(m), run: () => log(m) })),
    { label: 'Other', run: other },
  ];
}
