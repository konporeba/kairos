// Reminders on a task (S-10): when each one fires, the "Due now" list, and their labels.
// A reminder is always relative to the task's due date, so it moves with the date (roll-over,
// Move to…). The server computes the same moments in SQL (sync.reminder_moments) to send the
// notifications; the cases in reminders.test.ts are repeated in supabase/tests/reminder_job.test.sql.
import type { Task } from '@/lib/tasks';

/**
 * `{ minutes }`: before the due time (a task with no due time: on the due day at 09:00).
 * `{ days, at }`: on the due day, or `days` before it, at a local time HH:mm.
 */
export type Reminder = { minutes: number } | { days: number; at: string };

export const REMINDER_MINUTES = [0, 5, 15, 30, 60, 1440] as const;
export const MAX_REMINDERS = 3;
export const MAX_DAYS_BEFORE = 7;
export const DEFAULT_REMINDER_TIME = '09:00';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function reminderKey(r: Reminder): string {
  return 'minutes' in r ? `m${r.minutes}` : `d${r.days}@${r.at}`;
}

/** Like the server's sync.reminders: valid shapes only, each once, at most 3, in order; non-arrays are empty. */
export function reminderSet(value: unknown): Reminder[] {
  if (!Array.isArray(value)) return [];
  const out: Reminder[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= MAX_REMINDERS) break;
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    let clean: Reminder | null = null;
    if (typeof r.minutes === 'number' && (REMINDER_MINUTES as readonly number[]).includes(r.minutes)) {
      clean = { minutes: r.minutes };
    } else if (
      typeof r.days === 'number' &&
      Number.isInteger(r.days) &&
      r.days >= 0 &&
      r.days <= MAX_DAYS_BEFORE &&
      typeof r.at === 'string' &&
      HHMM.test(r.at)
    ) {
      clean = { days: r.days, at: r.at };
    }
    if (!clean || seen.has(reminderKey(clean))) continue;
    seen.add(reminderKey(clean));
    out.push(clean);
  }
  return out;
}

/** Offset of a time zone from UTC at an instant, in ms (positive east of Greenwich). */
function zoneOffset(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** A valid IANA zone, or Europe/Warsaw (like the server's sync.owner_time_zone). */
export function safeTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return 'Europe/Warsaw';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'Europe/Warsaw';
  }
}

/**
 * The instant of a local date and time in a zone. A time skipped by a DST change counts as
 * the offset before the change (02:30 on a spring-forward day = 03:30 summer time), as Postgres does.
 */
export function zonedInstant(day: string, hhmm: string, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const first = wall - zoneOffset(wall, timeZone);
  const second = wall - zoneOffset(first, timeZone);
  return new Date(second);
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d + n));
  return at.toISOString().slice(0, 10);
}

export type ReminderMoment = { key: string; at: Date };

/** When each of the task's reminders fires, in the owner's time zone; none without a due date. */
export function reminderMoments(
  task: Pick<Task, 'dueDate' | 'dueTime'> & { reminders: Reminder[] },
  timeZone: string,
): ReminderMoment[] {
  if (!task.dueDate) return [];
  const zone = safeTimeZone(timeZone);
  const seen = new Set<number>();
  const out: ReminderMoment[] = [];
  for (const r of reminderSet(task.reminders)) {
    let at: Date;
    if ('minutes' in r) {
      at = task.dueTime
        ? new Date(zonedInstant(task.dueDate, task.dueTime, zone).getTime() - r.minutes * 60_000)
        : zonedInstant(task.dueDate, DEFAULT_REMINDER_TIME, zone);
    } else {
      at = zonedInstant(addDays(task.dueDate, -r.days), r.at, zone);
    }
    if (seen.has(at.getTime())) continue;
    seen.add(at.getTime());
    out.push({ key: at.toISOString(), at });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export type DueNowItem<T> = { task: T; at: Date; key: string };

/**
 * Reminders that have fired today on tasks still open: the in-app fallback when a notification
 * did not arrive or push is off. One entry per task (its latest fired moment), newest first.
 * `dismissed` holds `<task id>|<moment key>` entries hidden on this device ("Got it").
 */
export function dueNow<T extends Pick<Task, 'id' | 'dueDate' | 'dueTime' | 'completedAt' | 'deletedAt'> & { reminders: Reminder[] }>(
  tasks: T[],
  timeZone: string,
  now: Date,
  dismissed: ReadonlySet<string> = new Set(),
): DueNowItem<T>[] {
  // Midnight in the owner's zone, the same zone the moments use (review F9).
  const zone = safeTimeZone(timeZone);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const startOfDay = zonedInstant(today, '00:00', zone).getTime();
  const out: DueNowItem<T>[] = [];
  for (const task of tasks) {
    if (task.completedAt || task.deletedAt || task.reminders.length === 0) continue;
    const fired = reminderMoments(task, timeZone).filter((m) => m.at.getTime() <= now.getTime() && m.at.getTime() >= startOfDay);
    const latest = fired[fired.length - 1];
    if (!latest || dismissed.has(`${task.id}|${latest.key}`)) continue;
    out.push({ task, at: latest.at, key: latest.key });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** A reminder in words, e.g. "15 min before", "1 day before at 18:00", "On the day at 09:00". */
export function reminderLabel(r: Reminder, hasDueTime: boolean): string {
  if ('minutes' in r) {
    if (!hasDueTime) return `On the day at ${DEFAULT_REMINDER_TIME}`;
    if (r.minutes === 0) return 'At the due time';
    if (r.minutes === 60) return '1 hour before';
    if (r.minutes === 1440) return '1 day before';
    return `${r.minutes} min before`;
  }
  if (r.days === 0) return `On the day at ${r.at}`;
  return `${r.days} ${r.days === 1 ? 'day' : 'days'} before at ${r.at}`;
}

/** The reminder choices offered in the editor for a task with or without a due time. */
export function reminderPresets(hasDueTime: boolean): Reminder[] {
  return hasDueTime
    ? REMINDER_MINUTES.map((minutes) => ({ minutes }))
    : [
        { days: 0, at: DEFAULT_REMINDER_TIME },
        { days: 1, at: DEFAULT_REMINDER_TIME },
        { days: 1, at: '18:00' },
        { days: 2, at: DEFAULT_REMINDER_TIME },
        { days: 7, at: DEFAULT_REMINDER_TIME },
      ];
}

export function sameReminder(a: Reminder, b: Reminder): boolean {
  return reminderKey(a) === reminderKey(b);
}

/**
 * A reminder typed by the owner at their own time: "7:30", "6pm", "2 days before at 7:30",
 * "1 day before 18:00". On the day unless days before are given (0–7). Null when not understood.
 */
export function parseReminderText(text: string): Reminder | null {
  const m = /^\s*(?:(\d)\s*days?\s*before\s*)?(?:at\s*)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*$/i.exec(text);
  if (!m) return null;
  const days = m[1] ? Number(m[1]) : 0;
  let h = Number(m[2]);
  const min = m[3] ? Number(m[3]) : 0;
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[4].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (days > MAX_DAYS_BEFORE || h > 23 || min > 59) return null;
  return { days, at: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
}
