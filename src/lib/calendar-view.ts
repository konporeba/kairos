// The in-app calendar (S-08): blocks per day as a time grid. Today shows the day plan's slots
// exactly as the Today screen does (the same `buildDayPlan` result is passed in); other days
// show only what is known about them, meetings and tasks fixed at a time (a start time, or a
// due time as TickTick means it: `fixedTimeOn`), plus an all-day row of tasks due that day.
// A day after today also shows the tasks planned for it (S-09: start date that day, no time)
// as planned blocks in its free time, placed by `placeGiven`, the same
// function the week plan uses, in the day plan's order; their times are a preview. A task
// already on Today (e.g. overdue) is in today's plan, so a future day leaves it out.
// S-10: a future day also shows the upcoming occurrences of repeating tasks (rules that repeat
// from the due date, up to 60 days ahead), read-only; they never feed a plan or the overload
// check. Pure.
import { dayGaps } from '@/lib/day-gaps';
import { type DayPlanResult, type EstimateLookup, fixedTimeOn, lengthOf, taskMinutes, usableHours } from '@/lib/day-plan';
import { type Meeting, meetingsOn } from '@/lib/meetings';
import { occurrences, parseRepeat } from '@/lib/recurrence';
import { hhmm, minutesOf, type Settings } from '@/lib/settings';
import { localDay, type Task, todayTasks } from '@/lib/tasks';
import { placeGiven } from '@/lib/week-plan';

const DAY_END = 24 * 60;

export type Block<T extends Task = Task> =
  | { kind: 'meeting'; meeting: Meeting; start: string; end: string }
  | {
      kind: 'task';
      task: T;
      start: string;
      end: string;
      /** At the task's own start time. */
      fixed: boolean;
      /** Pulled in by the day plan to fill free best hours (today only). */
      fill: boolean;
      /** Overlaps a meeting or another fixed task (today only, from the plan). */
      conflict: boolean;
      /** Planned for this future day (S-09): the time is a preview, not fixed. */
      planned: boolean;
    }
  /** A coming occurrence of a repeating task (S-10), at its due time: read-only, opens the live task. */
  | { kind: 'occurrence'; task: T; start: string; end: string };

/** How far ahead the Calendar draws occurrences of repeating tasks. */
export const OCCURRENCE_DAYS = 60;

export type CalendarDay<T extends Task = Task> = {
  date: string;
  /** Tasks without a time that day: due that day, planned but with no gap (other days), or not fitting today. */
  allDay: T[];
  /** By start time. */
  blocks: Block<T>[];
  /** Coming occurrences of repeating tasks with no due time that day (S-10). */
  upcoming: T[];
};

/** Whether `date` is a coming occurrence of a live repeating task (after its due date, from today up to 60 days). */
export function occursOn(task: Task, date: string, today: string): boolean {
  if (!task.repeatRule || task.repeatFrom === 'completion' || !task.dueDate || task.completedAt || task.deletedAt) return false;
  if (date <= task.dueDate || date <= today || date > addDays(today, OCCURRENCE_DAYS)) return false;
  const rule = parseRepeat(task.repeatRule);
  return rule !== null && occurrences(rule, date, date, 1).length === 1;
}

function hhmmOf(minutes: number): string {
  if (minutes >= DAY_END) return '24:00';
  const m = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

const byStart = <B extends { start: string; end: string }>(a: B, b: B) =>
  a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0;

/** `date` plus `days` days, as YYYY-MM-DD (device calendar). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + days));
}

/**
 * One day of the calendar. `plan` is today's `buildDayPlan` result and is used only when
 * `date` is today; other days are built from meetings and tasks fixed at a time that day, and
 * (after today, when `settings` are given) the tasks planned for that day.
 */
export function calendarDay<T extends Task>(
  date: string,
  {
    tasks,
    meetings,
    plan,
    now,
    settings,
    onToday: onTodayIds,
    estimates,
  }: {
    tasks: T[];
    meetings: Meeting[];
    plan: DayPlanResult<T> | null;
    now: Date;
    settings?: Pick<Settings, 'workStart' | 'workEnd' | 'bestStart' | 'bestEnd'>;
    /** Ids of the tasks on Today (see `todayTasks`); pass it to compute it once for several days. */
    onToday?: Set<string>;
    /** Learned estimates for tasks without a length (S-19), as the planners use them. */
    estimates?: EstimateLookup;
  },
): CalendarDay<T> {
  if (date === localDay(now) && plan && plan.date === date) {
    const blocks: Block<T>[] = plan.slots.map((s) =>
      s.kind === 'meeting'
        ? { kind: 'meeting', meeting: s.meeting, start: s.start, end: s.end }
        : {
            kind: 'task',
            task: s.task,
            start: s.start,
            end: s.end,
            fixed: s.fixed,
            fill: s.fill,
            conflict: s.conflict,
            planned: false,
          },
    );
    return { date, allDay: plan.overflow, blocks, upcoming: [] };
  }

  const blocks: Block<T>[] = [];
  for (const m of meetingsOn(meetings, date)) {
    if (minutesOf(m.endsAt) <= minutesOf(m.startsAt)) continue;
    blocks.push({ kind: 'meeting', meeting: m, start: m.startsAt, end: m.endsAt });
  }
  const allDay: T[] = [];
  const future = settings !== undefined && date > localDay(now);
  // A task already on Today (e.g. overdue) is in today's plan, not on its start day.
  const onToday = future ? (onTodayIds ?? new Set(todayTasks(tasks, now).map((t) => t.id))) : new Set<string>();
  const toPlan: T[] = [];
  for (const t of tasks) {
    if (t.deletedAt || t.completedAt) continue;
    if (onToday.has(t.id) && t.startDate === date) continue;
    const at = fixedTimeOn(t, date);
    if (at) {
      const start = minutesOf(at);
      blocks.push({
        kind: 'task',
        task: t,
        start: at,
        end: hhmmOf(start + taskMinutes(t, estimates)),
        fixed: true,
        fill: false,
        conflict: false,
        planned: false,
      });
    } else if (future && t.startDate === date) {
      toPlan.push(t);
    } else if (t.dueDate === date) {
      allDay.push(t);
    }
  }

  if (future && toPlan.length > 0) {
    const hours = usableHours(settings);
    const gaps = dayGaps(
      { start: minutesOf(hours.workStart), end: minutesOf(hours.workEnd) },
      { start: minutesOf(hours.bestStart), end: minutesOf(hours.bestEnd) },
      blocks.map((b) => ({ start: minutesOf(b.start), end: minutesOf(b.end) })),
    );
    const { placed, unplaced } = placeGiven(date, toPlan, gaps, now, undefined, lengthOf(estimates));
    allDay.push(...unplaced);
    for (const { task, start } of placed) {
      blocks.push({
        kind: 'task',
        task,
        start: hhmmOf(start),
        end: hhmmOf(start + taskMinutes(task, estimates)),
        fixed: false,
        fill: false,
        conflict: false,
        planned: true,
      });
    }
  }

  // Occurrences come last, so they never take a planned task's gap.
  const upcoming: T[] = [];
  if (date > localDay(now)) {
    const today = localDay(now);
    for (const t of tasks) {
      if (!occursOn(t, date, today)) continue;
      const at = hhmm(t.dueTime);
      if (at) {
        blocks.push({ kind: 'occurrence', task: t, start: at, end: hhmmOf(minutesOf(at) + taskMinutes(t, estimates)) });
      } else {
        upcoming.push(t);
      }
    }
  }

  allDay.sort(
    (a, b) =>
      (a.dueTime ?? '99:99').localeCompare(b.dueTime ?? '99:99') ||
      Date.parse(a.capturedAt) - Date.parse(b.capturedAt) ||
      (a.id < b.id ? -1 : 1),
  );
  return { date, allDay, blocks: blocks.sort(byStart), upcoming };
}

export type Placed<B> = { block: B; column: number; columns: number };

/**
 * Side-by-side columns for overlapping blocks: each group of blocks that overlap (directly or
 * through one another) shares its width; each block takes the leftmost free column.
 */
export function layoutColumns<B extends { start: string; end: string }>(blocks: B[]): Placed<B>[] {
  const sorted = [...blocks].sort(byStart);
  const out: Placed<B>[] = [];
  let group: Placed<B>[] = [];
  let colEnds: number[] = [];
  let groupEnd = -1;
  const close = () => {
    for (const p of group) p.columns = colEnds.length;
    out.push(...group);
    group = [];
    colEnds = [];
  };
  for (const block of sorted) {
    const start = minutesOf(block.start);
    // A zero-length block still takes a sliver of time so it can be seen and laid out.
    const end = Math.max(minutesOf(block.end), start + 1);
    if (start >= groupEnd) close();
    let column = colEnds.findIndex((e) => e <= start);
    if (column === -1) {
      column = colEnds.length;
      colEnds.push(end);
    } else {
      colEnds[column] = end;
    }
    group.push({ block, column, columns: 0 });
    groupEnd = Math.max(groupEnd, end);
  }
  close();
  return out;
}
