// The in-app calendar (S-08): blocks per day as a time grid. Today shows the day plan's slots
// exactly as the Today screen does (the same `buildDayPlan` result is passed in); other days
// show only what is known about them, meetings and tasks fixed at a time, plus an all-day row
// of tasks due that day. A day after today also shows the tasks planned for it (S-09: start
// date that day, no time) as planned blocks in its free time, placed with the shared gap helper
// in the day plan's order (Q1 → Q4, Q2 in best hours first); their times are a preview. Pure.
import { dayGaps } from '@/lib/day-gaps';
import { type DayPlanResult, taskMinutes, usableHours } from '@/lib/day-plan';
import { type Meeting, meetingsOn } from '@/lib/meetings';
import { quadrantOf } from '@/lib/priority';
import { hhmm, minutesOf, type Settings } from '@/lib/settings';
import { localDay, type Task, todayTasks } from '@/lib/tasks';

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
    };

export type CalendarDay<T extends Task = Task> = {
  date: string;
  /** Tasks without a time that day: due that day, planned but with no gap (other days), or not fitting today. */
  allDay: T[];
  /** By start time. */
  blocks: Block<T>[];
};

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
  }: {
    tasks: T[];
    meetings: Meeting[];
    plan: DayPlanResult<T> | null;
    now: Date;
    settings?: Pick<Settings, 'workStart' | 'workEnd' | 'bestStart' | 'bestEnd'>;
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
    return { date, allDay: plan.overflow, blocks };
  }

  const blocks: Block<T>[] = [];
  for (const m of meetingsOn(meetings, date)) {
    if (minutesOf(m.endsAt) <= minutesOf(m.startsAt)) continue;
    blocks.push({ kind: 'meeting', meeting: m, start: m.startsAt, end: m.endsAt });
  }
  const allDay: T[] = [];
  const future = settings !== undefined && date > localDay(now);
  // A task already on Today (e.g. overdue) is in today's plan, not on its start day.
  const onToday = future ? new Set(todayTasks(tasks, now).map((t) => t.id)) : new Set<string>();
  const toPlan: T[] = [];
  for (const t of tasks) {
    if (t.deletedAt || t.completedAt) continue;
    const at = t.startDate === date ? hhmm(t.startTime) : null;
    if (at) {
      const start = minutesOf(at);
      blocks.push({
        kind: 'task',
        task: t,
        start: at,
        end: hhmmOf(start + taskMinutes(t)),
        fixed: true,
        fill: false,
        conflict: false,
        planned: false,
      });
    } else if (future && t.startDate === date && !onToday.has(t.id)) {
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
    const quadrant = new Map(toPlan.map((t) => [t.id, quadrantOf(t, now).quadrant]));
    toPlan.sort(
      (a, b) =>
        (quadrant.get(a.id) ?? 4) - (quadrant.get(b.id) ?? 4) ||
        (a.dueDate ?? '9999-99-99').localeCompare(b.dueDate ?? '9999-99-99') ||
        (hhmm(a.dueTime) ?? '99:99').localeCompare(hhmm(b.dueTime) ?? '99:99') ||
        Date.parse(a.capturedAt) - Date.parse(b.capturedAt) ||
        (a.id < b.id ? -1 : 1),
    );
    for (const t of toPlan) {
      const minutes = taskMinutes(t);
      const due = t.dueDate === date ? hhmm(t.dueTime) : null;
      let at: number | null = due ? gaps.fit(minutes, { endBy: minutesOf(due) }) : null;
      if (at === null && quadrant.get(t.id) === 2) at = gaps.fit(minutes, { best: true });
      if (at === null) at = gaps.fit(minutes);
      if (at === null) {
        allDay.push(t);
        continue;
      }
      gaps.take({ start: at, end: at + minutes });
      blocks.push({
        kind: 'task',
        task: t,
        start: hhmmOf(at),
        end: hhmmOf(at + minutes),
        fixed: false,
        fill: false,
        conflict: false,
        planned: true,
      });
    }
  }

  allDay.sort(
    (a, b) =>
      (a.dueTime ?? '99:99').localeCompare(b.dueTime ?? '99:99') ||
      Date.parse(a.capturedAt) - Date.parse(b.capturedAt) ||
      (a.id < b.id ? -1 : 1),
  );
  return { date, allDay, blocks: blocks.sort(byStart) };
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
