// The calendar grid's arithmetic (round three, TickTick-like): snapping a pointer to 15 minutes,
// ISO week numbers, lanes for the all-day row (tasks over several days as bars), and what a task
// dragged to another time writes. Pure.
import { fixedTimeOn } from '@/lib/day-plan';
import { hhmm } from '@/lib/settings';
import type { Task } from '@/lib/tasks';

/** The step a drag snaps to, in minutes. */
export const SNAP_MINUTES = 15;
/** Pixels per hour: the zoom's bounds and default. */
export const HOUR_MIN = 32;
export const HOUR_MAX = 160;
export const HOUR_DEFAULT = 56;

/** Minutes from midnight, snapped down to `step` and kept inside the day. */
export function snapMinutes(minutes: number, step = SNAP_MINUTES): number {
  return Math.max(0, Math.min(24 * 60 - step, Math.floor(minutes / step) * step));
}

/** "HH:MM" for minutes from midnight (24:00 at the day's end). */
export function clock(minutes: number): string {
  const m = Math.max(0, Math.min(24 * 60, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** The next zoom step (×1.25 in, ÷1.25 out), inside the bounds. */
export function zoomed(hour: number, direction: 1 | -1): number {
  const next = direction > 0 ? hour * 1.25 : hour / 1.25;
  return Math.round(Math.max(HOUR_MIN, Math.min(HOUR_MAX, next)));
}

/** The ISO 8601 week number of a day (weeks start on Monday; week 1 holds the year's first Thursday). */
export function isoWeek(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return Math.ceil(((day.getTime() - yearStart) / 86400000 + 1) / 7);
}

export type Spanned<T> = { item: T; from: number; to: number; lane: number };

/**
 * Lanes for the all-day row: each item runs over day indexes `from`..`to` (inclusive, already
 * clipped to the shown days); longer items first, then earlier ones, each in the first lane
 * free over its days.
 */
export function allDayLanes<T>(items: { item: T; from: number; to: number }[]): Spanned<T>[] {
  const sorted = [...items].sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
  const lanes: boolean[][] = [];
  return sorted.map((s) => {
    let lane = lanes.findIndex((used) => !used.slice(s.from, s.to + 1).some(Boolean));
    if (lane === -1) {
      lane = lanes.length;
      lanes.push([]);
    }
    for (let i = s.from; i <= s.to; i++) lanes[lane][i] = true;
    return { ...s, lane };
  });
}

/** Whether a task runs over several days (a start day before its due day). */
export function spansDays(task: Pick<Task, 'startDate' | 'dueDate'>): boolean {
  return task.startDate !== null && task.dueDate !== null && task.startDate < task.dueDate;
}

/**
 * The owner's edit when a task's block is dragged to `date` at `time`: a task at its start time
 * moves its start; one at its due time moves its due day and time (a later day counts as a
 * postponement, as any owner move does); a task the plan placed gets that time as its own, as
 * its due time when it is due that day or has no due day (or is due earlier), else as a start
 * on that day before its deadline.
 */
export function moveFields(task: Pick<Task, 'startDate' | 'startTime' | 'dueDate' | 'dueTime'>, from: string, date: string, time: string): Record<string, string> {
  const at = fixedTimeOn(task, from);
  if (at !== null && task.startDate === from && hhmm(task.startTime) === at) return { start_date: date, start_time: time };
  if (at !== null || task.dueDate === null || task.dueDate <= date) {
    const fields: Record<string, string> = { due_date: date, due_time: time };
    // A start after the new due day would not hold: the task then starts that day.
    if (task.startDate !== null && task.startDate > date) fields.start_date = date;
    return fields;
  }
  return { start_date: date, start_time: time };
}
