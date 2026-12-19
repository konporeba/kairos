// Overload (S-07, FR-023): whether today and the next 7 days hold more work than the free time,
// and what to defer where. Pure and deterministic, computed on the device like the day plan.
//
// Today is overloaded when any task lands in "Doesn't fit today" (the warning and the list never
// disagree). Fit depends on gaps, not totals, so the day suggester re-runs the planner with tasks
// left out instead of estimating.
//
// The next 7 days (today + 6) are checked by deadline: for each day, the open work due on or
// before it must fit in the free time from now to that day's end. Today counts the day plan's
// placed tasks against its free time plus those tasks' minutes; what doesn't fit today carries to
// the next work day (it rolls over). A future day's free time is its work window minus meetings
// and tasks fixed at a time that day, or nothing when it is not a work day. Undated tasks never
// count.
//
// Suggestions go lowest priority first (Q4, with a delete hint, then Q3, then Q2), never Q1, a
// task at a set time, a pinned task or a task due at a time today; just enough to make it fit.
// Each goes to the first work day in the 7 days where it fits without causing overload from that
// day on, else to the first work day after them.
import { buildDayPlan, type DayPlanResult, dayIsOver, type PlanInput, taskMinutes, type TaskSlot, usableHours } from '@/lib/day-plan';
import { meetingsOn } from '@/lib/meetings';
import { addDays } from '@/lib/postponements';
import { quadrantOf } from '@/lib/priority';
import { hhmm, isWorkDay, minutesOf, type Settings } from '@/lib/settings';
import { localDay, type Task } from '@/lib/tasks';

/** Days the week check covers: today and the next 6. */
export const WEEK_DAYS = 7;

export type Deferral<T extends Task = Task> = {
  task: T;
  /** Where to move the due date ("YYYY-MM-DD"). */
  to: string;
  /** Not urgent and not important: suggest deleting it too. */
  deleteHint: boolean;
};

export type DayOverload<T extends Task = Task> = {
  /** Minutes of the tasks that don't fit today. */
  overMinutes: number;
  suggestions: Deferral<T>[];
};

export type WeekOverload<T extends Task = Task> = {
  /** The first day whose work due by then exceeds the free time until then. */
  day: string;
  dueMinutes: number;
  freeMinutes: number;
  suggestions: Deferral<T>[];
};

export type OverloadInput<T extends Task> = Omit<PlanInput<T>, 'settings'> & {
  settings: Pick<Settings, 'workStart' | 'workEnd' | 'bestStart' | 'bestEnd' | 'workDays'>;
};

export type Overload<T extends Task = Task> = { day: DayOverload<T> | null; week: WeekOverload<T> | null };

/** "1 h 30m", "45m", "2 h"; "0 h" for nothing. */
export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return rest === 0 ? '0 h' : `${rest}m`;
  return rest === 0 ? `${h} h` : `${h} h ${rest}m`;
}

/** Whether the owner may be told to defer this task (it is open, movable and not Q1). */
export function deferrable(task: Task, now: Date, slot?: TaskSlot): boolean {
  if (task.completedAt || task.deletedAt) return false;
  if (slot && (slot.fixed || slot.pinned || slot.fill)) return false;
  const today = localDay(now);
  if (task.dueDate === today && hhmm(task.dueTime)) return false;
  if (task.startDate === today && hhmm(task.startTime)) return false;
  return quadrantOf(task, now).quadrant !== 1;
}

/** Free minutes of a future day: its work window minus meetings and tasks fixed at a time, or 0. */
export function dayCapacity<T extends Task>(date: string, input: OverloadInput<T>): number {
  if (!isWorkDay(date, input.settings)) return 0;
  const hours = usableHours(input.settings);
  const start = minutesOf(hours.workStart);
  const end = minutesOf(hours.workEnd);
  const busy: [number, number][] = [];
  for (const m of meetingsOn(input.meetings, date)) busy.push([minutesOf(m.startsAt), minutesOf(m.endsAt)]);
  for (const t of input.tasks) {
    const at = fixedAt(t, date);
    if (at !== null) busy.push([at, at + taskMinutes(t)]);
  }
  // Minutes of the window not covered by any busy range.
  busy.sort((a, b) => a[0] - b[0]);
  let free = 0;
  let cursor = start;
  for (const [s, e] of busy) {
    if (e <= cursor) continue;
    if (s >= end) break;
    if (s > cursor) free += s - cursor;
    cursor = Math.max(cursor, e);
    if (cursor >= end) break;
  }
  if (cursor < end) free += end - cursor;
  return free;
}

/** Start minute of an open task fixed at a time on `date`, else null. */
function fixedAt(task: Task, date: string): number | null {
  if (task.completedAt || task.deletedAt || task.startDate !== date) return null;
  const at = hhmm(task.startTime);
  return at ? minutesOf(at) : null;
}

type Candidate<T extends Task> = { task: T; at: number; minutes: number; quadrant: number };

/** Lowest priority first: Q4, Q3, Q2; then the later deadline, then the newer capture. */
function byLeastImportant<T extends Task>(a: Candidate<T>, b: Candidate<T>): number {
  const dueA = a.task.dueDate ?? '';
  const dueB = b.task.dueDate ?? '';
  return (
    b.quadrant - a.quadrant ||
    b.at - a.at ||
    (dueA === dueB ? 0 : dueA < dueB ? 1 : -1) ||
    Date.parse(b.task.capturedAt) - Date.parse(a.task.capturedAt) ||
    (a.task.id < b.task.id ? -1 : 1)
  );
}

/** First day index (0-based) where cumulative load exceeds cumulative capacity, with the sums. */
function firstFailure(load: number[], cap: number[]): { i: number; due: number; free: number } | null {
  let due = 0;
  let free = 0;
  for (let i = 0; i < load.length; i++) {
    due += load[i];
    free += cap[i];
    if (due > free) return { i, due, free };
  }
  return null;
}

/** Whether `minutes` more on day `t` keeps every day from `t` on within its free time. */
function fitsFrom(load: number[], cap: number[], t: number, minutes: number): boolean {
  let due = 0;
  let free = 0;
  for (let i = 0; i < load.length; i++) {
    due += load[i] + (i === t ? minutes : 0);
    free += cap[i];
    if (i >= t && due > free) return false;
  }
  return true;
}

export function overloadOf<T extends Task>(input: OverloadInput<T>, plan?: DayPlanResult<T>): Overload<T> {
  const { now } = input;
  const today = localDay(now);
  const first = plan ?? buildDayPlan(input);
  const quadrant = (t: Task) => quadrantOf(t, now).quadrant;
  const replan = (left: Set<string>) => buildDayPlan({ ...input, tasks: input.tasks.filter((t) => !left.has(t.id)) });

  // Today: leave out the least important tasks until everything fits, then put back any that
  // turn out not to be needed (most important first).
  let finalPlan = first;
  let dayTasks: Candidate<T>[] = [];
  let overMinutes = 0;
  const dayOver = first.overflow.length > 0 && !dayIsOver(first, now);
  if (dayOver) {
    overMinutes = first.overflow.reduce((sum, t) => sum + taskMinutes(t), 0);
    const placed = first.slots.filter((s): s is TaskSlot<T> => s.kind === 'task' && deferrable(s.task, now, s));
    const pool: Candidate<T>[] = [
      ...placed.map((s) => s.task),
      ...first.overflow.filter((t) => deferrable(t, now)),
    ]
      .map((task) => ({ task, at: 0, minutes: taskMinutes(task), quadrant: quadrant(task) }))
      .sort(byLeastImportant);
    let left = new Set<string>();
    for (const c of pool) {
      if (finalPlan.overflow.length === 0) break;
      left = new Set([...left, c.task.id]);
      finalPlan = replan(left);
    }
    let chosen = pool.filter((c) => left.has(c.task.id));
    if (finalPlan.overflow.length === 0) {
      for (const c of [...chosen].reverse()) {
        const without = new Set([...left].filter((id) => id !== c.task.id));
        const tried = replan(without);
        if (tried.overflow.length === 0) {
          left = without;
          finalPlan = tried;
        }
      }
      chosen = chosen.filter((c) => left.has(c.task.id));
    }
    dayTasks = chosen;
  }

  // The next 7 days, by deadline, after today's suggested deferrals.
  const days = Array.from({ length: WEEK_DAYS }, (_, i) => addDays(today, i));
  const placedToday = finalPlan.slots.filter((s): s is TaskSlot<T> => s.kind === 'task' && !s.fill);
  const placedMinutes = placedToday.reduce((sum, s) => sum + taskMinutes(s.task), 0);
  const onToday = new Set([...placedToday.map((s) => s.task.id), ...finalPlan.overflow.map((t) => t.id)]);
  const deferredToday = new Set(dayTasks.map((c) => c.task.id));
  const load = days.map(() => 0);
  const cap = days.map((d, i) => (i === 0 ? finalPlan.freeMinutes + placedMinutes : dayCapacity(d, input)));
  load[0] = placedMinutes;
  const carryTo = days.findIndex((d, i) => i > 0 && isWorkDay(d, input.settings));
  if (carryTo > 0) load[carryTo] += finalPlan.overflow.reduce((sum, t) => sum + taskMinutes(t), 0);
  const futureTasks: Candidate<T>[] = [];
  for (const t of input.tasks) {
    if (t.completedAt || t.deletedAt || onToday.has(t.id) || deferredToday.has(t.id) || !t.dueDate) continue;
    const at = days.indexOf(t.dueDate);
    if (at <= 0) continue;
    if (days.some((d) => fixedAt(t, d) !== null)) continue; // reserves its own time
    const minutes = taskMinutes(t);
    load[at] += minutes;
    futureTasks.push({ task: t, at, minutes, quadrant: quadrant(t) });
  }

  const failing = firstFailure(load, cap);
  let weekTasks: Candidate<T>[] = [];
  if (failing) {
    const pool: Candidate<T>[] = [
      ...placedToday
        .filter((s) => deferrable(s.task, now, s))
        .map((s) => ({ task: s.task, at: 0, minutes: taskMinutes(s.task), quadrant: quadrant(s.task) })),
      ...futureTasks.filter((c) => deferrable(c.task, now)),
    ].sort(byLeastImportant);
    const removed: Candidate<T>[] = [];
    for (let f = firstFailure(load, cap); f !== null; f = firstFailure(load, cap)) {
      const upTo = f.i;
      const next = pool.find((c) => c.at <= upTo && !removed.includes(c));
      if (!next) break;
      removed.push(next);
      load[next.at] -= next.minutes;
    }
    if (!firstFailure(load, cap)) {
      for (const c of [...removed].reverse()) {
        load[c.at] += c.minutes;
        if (firstFailure(load, cap)) load[c.at] -= c.minutes;
        else removed.splice(removed.indexOf(c), 1);
      }
    }
    weekTasks = pool.filter((c) => removed.includes(c));
  }

  // Where each suggestion goes: the first work day after its deadline (and after today) where it
  // fits from then on, else the first work day after the 7 days.
  const target = (c: Candidate<T>): string => {
    for (let t = Math.max(c.at, 0) + 1; t < WEEK_DAYS; t++) {
      if (!isWorkDay(days[t], input.settings)) continue;
      if (fitsFrom(load, cap, t, c.minutes)) {
        load[t] += c.minutes;
        return days[t];
      }
    }
    let d = addDays(today, WEEK_DAYS);
    while (!isWorkDay(d, input.settings)) d = addDays(d, 1);
    return d;
  };
  const deferral = (c: Candidate<T>): Deferral<T> => ({ task: c.task, to: target(c), deleteHint: c.quadrant === 4 });

  const daySuggestions = dayTasks.map(deferral);
  const weekSuggestions = weekTasks.map(deferral);
  return {
    day: dayOver ? { overMinutes, suggestions: daySuggestions } : null,
    week: failing
      ? { day: days[failing.i], dueMinutes: failing.due, freeMinutes: failing.free, suggestions: weekSuggestions }
      : null,
  };
}
