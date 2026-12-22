// The owner's decisions on a stuck task (S-21, FR-029): hand it off, book a slot, keep it as
// is (and, from phase 4, break it down). Each is one owner update that also stamps
// stuck_decided_at, so the prompt stays away until the task is postponed again (see `isStuck`
// in postponements.ts). Delete needs no stamp. Pure: the screens send what these return.
import { moveToDate } from '@/lib/postponements';
import { typedTime } from '@/lib/settings';
import { type Task, type TaskFields, waitingName } from '@/lib/tasks';

/** The decision stamp: the moment the owner decided. */
function stamp(now: Date): Pick<TaskFields, 'stuck_decided_at'> {
  return { stuck_decided_at: now.toISOString() };
}

/** Keep as is: the decision alone. */
export function keepFields(now: Date): TaskFields {
  return stamp(now);
}

/** Hand off: waiting on `name` with a follow-up day; null when no name was given. */
export function handOffFields(name: string, followUpOn: string, now: Date): TaskFields | null {
  const person = waitingName(name);
  if (!person) return null;
  return { waiting_for: person, follow_up_on: followUpOn, ...stamp(now) };
}

export type Slot = { day: string; time: string; minutes: number | null };

/**
 * Book a slot: the start day and time (a fixed slot in that day's plan) and, when given, the
 * length. A due date earlier than the slot moves to the slot's day (an owner postponement, like
 * any move: honest counts); a later one, or none, stays. The slot is from now on: today only
 * at a time still ahead.
 */
export function bookSlotFields(
  task: Pick<Task, 'dueDate'>,
  slot: Slot,
  now: Date,
  today: string,
): { fields: TaskFields } | { problem: string } {
  const time = typedTime(slot.time);
  if (!time) return { problem: 'Type a time — e.g. 10:00 or 1030.' };
  if (slot.day < today) return { problem: 'Pick a day from today on.' };
  if (slot.day === today) {
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const [h, m] = time.split(':').map(Number);
    if (h * 60 + m <= nowMinutes) return { problem: 'That time has passed — pick a later one.' };
  }
  const fields: TaskFields = { start_date: slot.day, start_time: time, ...stamp(now) };
  if (slot.minutes !== null) fields.duration_minutes = slot.minutes;
  if (task.dueDate !== null && task.dueDate < slot.day) fields.due_date = slot.day;
  return { fields };
}

/** The day a typed phrase means for a slot ("fri", "in 3 days"), or why it can't be used. */
export function slotDay(phrase: string, now: Date, today: string): { date: string } | { problem: string } {
  const result = moveToDate(phrase, now, today);
  // Move to… starts tomorrow; a slot may also be today.
  if ('problem' in result && phrase.trim().toLowerCase() === 'today') return { date: today };
  return result;
}
