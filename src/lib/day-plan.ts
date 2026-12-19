// The day planner (S-05): places today's tasks into time slots between the owner's meetings,
// inside the work day, by the PRD's rules. Pure and deterministic: the Today screen re-runs it
// on every change and every minute, so the plan re-flows on its own. It never changes a task;
// the owner's choices (approved order, pinned times) come from the stored day plan.
//
// Placement (PRD Business Logic):
//   1. Busy: meetings, and tasks with a start time today (fixed; kept at their time even when
//      they overlap a meeting, marked as a conflict).
//   2. Pinned tasks at their pinned time (a pin in the past or outside the day is ignored).
//   3. If the plan was approved: the approved order, for tasks still in it.
//   4. The rest by rule: tasks due at a time today (earliest first, ending by that time when
//      possible), then Q1, Q2 (best hours first), Q3, Q4; ties keep the Today list's order.
//   5. Time left in the best hours is filled with open, undated important-not-urgent tasks
//      (oldest capture first).
// Each task takes one free gap from now on (it is not split); a task that fits nowhere is
// listed as not fitting. A task without a duration counts as 30 minutes.
import type { DayPlan } from '@/lib/day-plans';
import { type Meeting, meetingsOn } from '@/lib/meetings';
import { type Quadrant, quadrantOf } from '@/lib/priority';
import { DEFAULT_HOURS, hhmm, minutesOf, type Settings } from '@/lib/settings';
import { localDay, type Task, todayTasks } from '@/lib/tasks';

/** Minutes a task without a duration is planned for. */
export const DEFAULT_TASK_MINUTES = 30;

export type MeetingSlot = { kind: 'meeting'; meeting: Meeting; start: string; end: string };
export type TaskSlot<T extends Task = Task> = {
  kind: 'task';
  task: T;
  start: string;
  end: string;
  /** Placed at its own start time. */
  fixed: boolean;
  /** Placed at the time the owner pinned. */
  pinned: boolean;
  /** Planned with the 30-minute default (the task has no duration). */
  estimated: boolean;
  /** Not on Today: pulled in to fill free best hours. */
  fill: boolean;
  /** Arrived after the plan was approved. */
  isNew: boolean;
  /** Overlaps a meeting or another fixed task. */
  conflict: boolean;
};
export type Slot<T extends Task = Task> = MeetingSlot | TaskSlot<T>;

export type DayPlanResult<T extends Task = Task> = {
  date: string;
  /** Meetings and placed tasks, by start time. */
  slots: Slot<T>[];
  /** Today's open tasks that fit in no free time, in priority order. */
  overflow: T[];
  /** Ids of tasks (placed or not fitting) that arrived after the plan was approved. */
  newTaskIds: string[];
  /** Tasks completed today. */
  done: T[];
  /** Free minutes left in the work day from now on. */
  freeMinutes: number;
  /** The work day used (the owner's, or the default when theirs makes no sense). */
  hours: { workStart: string; workEnd: string; bestStart: string; bestEnd: string };
};

export type PlanInput<T extends Task> = {
  tasks: T[];
  meetings: Meeting[];
  settings: Pick<Settings, 'workStart' | 'workEnd' | 'bestStart' | 'bestEnd'>;
  plan: DayPlan | null;
  now: Date;
};

type Range = { start: number; end: number };

const DAY_END = 24 * 60;

function hhmmOf(minutes: number): string {
  const m = Math.max(0, Math.min(DAY_END - 1, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** End as "HH:MM", with a block reaching midnight shown as 24:00. */
function endOf(minutes: number): string {
  return minutes >= DAY_END ? '24:00' : hhmmOf(minutes);
}

/** The owner's hours when they make sense, else the defaults; best hours clipped to the work day. */
export function usableHours(settings: PlanInput<Task>['settings']): DayPlanResult['hours'] {
  const t = (v: string, d: string) => hhmm(v) ?? d;
  let workStart = t(settings.workStart, DEFAULT_HOURS.workStart);
  let workEnd = t(settings.workEnd, DEFAULT_HOURS.workEnd);
  if (minutesOf(workStart) >= minutesOf(workEnd)) ({ workStart, workEnd } = DEFAULT_HOURS);
  let bestStart = t(settings.bestStart, DEFAULT_HOURS.bestStart);
  let bestEnd = t(settings.bestEnd, DEFAULT_HOURS.bestEnd);
  const bs = Math.max(minutesOf(bestStart), minutesOf(workStart));
  const be = Math.min(minutesOf(bestEnd), minutesOf(workEnd));
  if (bs >= be) {
    bestStart = workStart;
    bestEnd = hhmmOf(Math.min(minutesOf(workStart) + 180, minutesOf(workEnd)));
  } else {
    bestStart = hhmmOf(bs);
    bestEnd = hhmmOf(be);
  }
  return { workStart, workEnd, bestStart, bestEnd };
}

/** Free ranges of `window` once `busy` is taken out. */
function subtract(window: Range, busy: Range[]): Range[] {
  let free: Range[] = window.end > window.start ? [window] : [];
  for (const b of busy) {
    const next: Range[] = [];
    for (const f of free) {
      if (b.end <= f.start || b.start >= f.end) {
        next.push(f);
        continue;
      }
      if (b.start > f.start) next.push({ start: f.start, end: b.start });
      if (b.end < f.end) next.push({ start: b.end, end: f.end });
    }
    free = next;
  }
  return free.sort((a, b) => a.start - b.start);
}

const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end;

/** Earliest start in `free` (inside `within`, and ending by `endBy` when given) for `minutes`. */
function firstFit(free: Range[], minutes: number, within?: Range, endBy?: number): number | null {
  for (const f of free) {
    const start = within ? Math.max(f.start, within.start) : f.start;
    const end = within ? Math.min(f.end, within.end) : f.end;
    if (end - start < minutes) continue;
    if (endBy !== undefined && start + minutes > endBy) continue;
    return start;
  }
  return null;
}

/** Minutes the planner gives a task (its duration, else the 30-minute default). */
export function taskMinutes(task: Task): number {
  return lengthOf(task).minutes;
}

/** Duration in minutes, and whether it is the default. */
function lengthOf(task: Task): { minutes: number; estimated: boolean } {
  return task.durationMinutes && task.durationMinutes > 0
    ? { minutes: task.durationMinutes, estimated: false }
    : { minutes: DEFAULT_TASK_MINUTES, estimated: true };
}

export function buildDayPlan<T extends Task>({ tasks, meetings, settings, plan, now }: PlanInput<T>): DayPlanResult<T> {
  const date = localDay(now);
  const hours = usableHours(settings);
  const nowMin = now.getHours() * 60 + now.getMinutes() + (now.getSeconds() > 0 ? 1 : 0);
  const work: Range = { start: Math.max(minutesOf(hours.workStart), nowMin), end: minutesOf(hours.workEnd) };
  const best: Range = { start: minutesOf(hours.bestStart), end: minutesOf(hours.bestEnd) };
  const todayPlan = plan && plan.planDate === date ? plan : null;
  const approved = todayPlan?.approvedAt ? new Set(todayPlan.taskOrder) : null;

  const onToday = todayTasks(tasks, now);
  const done = onToday.filter((t) => t.completedAt !== null);
  const open = onToday.filter((t) => t.completedAt === null);
  const quadrant = new Map<string, Quadrant>(open.map((t) => [t.id, quadrantOf(t, now).quadrant]));

  const slots: Slot<T>[] = [];
  const busy: Range[] = [];

  // 1. Meetings (only those that make sense), then fixed tasks.
  for (const m of meetingsOn(meetings, date)) {
    const range = { start: minutesOf(m.startsAt), end: minutesOf(m.endsAt) };
    if (range.end <= range.start) continue;
    busy.push(range);
    slots.push({ kind: 'meeting', meeting: m, start: m.startsAt, end: m.endsAt });
  }
  const meetingRanges = [...busy];

  const taskSlot = (task: T, start: number, extra: Partial<TaskSlot<T>> = {}): TaskSlot<T> => {
    const { minutes, estimated } = lengthOf(task);
    return {
      kind: 'task',
      task,
      start: hhmmOf(start),
      end: endOf(start + minutes),
      fixed: false,
      pinned: false,
      estimated,
      fill: false,
      isNew: false,
      conflict: false,
      ...extra,
    };
  };

  const fixedRanges: Range[] = [];
  const placed = new Set<string>();
  for (const task of open) {
    const at = task.startDate === date ? hhmm(task.startTime) : null;
    if (!at) continue;
    const range = { start: minutesOf(at), end: minutesOf(at) + lengthOf(task).minutes };
    const conflict = meetingRanges.some((r) => overlaps(r, range)) || fixedRanges.some((r) => overlaps(r, range));
    fixedRanges.push(range);
    busy.push(range);
    placed.add(task.id);
    slots.push(taskSlot(task, range.start, { fixed: true, conflict }));
  }

  // 2. Pins: at the pinned time when it is inside the work day and has not ended yet (a task
  // pinned at 10:00 stays there while the owner works on it).
  for (const task of open) {
    if (placed.has(task.id)) continue;
    const pin = hhmm(todayPlan?.pins[task.id]);
    if (!pin) continue;
    const range = { start: minutesOf(pin), end: minutesOf(pin) + lengthOf(task).minutes };
    if (!pinFits(range.start, range.end - range.start, hours) || range.end <= nowMin) continue;
    const conflict = busy.some((r) => overlaps(r, range));
    busy.push(range);
    placed.add(task.id);
    slots.push(
      taskSlot(task, range.start, { pinned: true, conflict, isNew: approved !== null && !approved.has(task.id) }),
    );
  }

  // 3–4. The order to place the rest in.
  const dueAt = (t: T) => (t.dueDate === date ? hhmm(t.dueTime) : null);
  const remaining = open.filter((t) => !placed.has(t.id));
  const inApproved =
    todayPlan && approved
      ? todayPlan.taskOrder.map((id) => remaining.find((t) => t.id === id)).filter((t): t is T => !!t)
      : [];
  const byRule = remaining
    .filter((t) => !inApproved.includes(t))
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const da = dueAt(a.t);
      const db = dueAt(b.t);
      if (da && db) return da < db ? -1 : da > db ? 1 : a.i - b.i;
      if (da) return -1;
      if (db) return 1;
      return (quadrant.get(a.t.id) ?? 4) - (quadrant.get(b.t.id) ?? 4) || a.i - b.i;
    })
    .map(({ t }) => t);

  const overflow: T[] = [];
  // `after`: the approved order is replayed in time order, so each approved task starts no
  // earlier than the one before it (when it can; else it takes any free time rather than not fit).
  let after = work.start;
  const place = (task: T, isNew: boolean, inOrder = false) => {
    const { minutes } = lengthOf(task);
    const all = subtract(work, busy);
    const later = all.map((r) => ({ start: Math.max(r.start, after), end: r.end })).filter((r) => r.end > r.start);
    const start = (inOrder ? pick(later) : null) ?? pick(all);
    if (start === null) {
      overflow.push(task);
      return;
    }
    if (inOrder) after = start;
    busy.push({ start, end: start + minutes });
    slots.push(taskSlot(task, start, { isNew }));

    function pick(free: Range[]): number | null {
      const due = dueAt(task);
      const endBy = due ? minutesOf(due) : undefined;
      let at: number | null = null;
      if (endBy !== undefined) at = firstFit(free, minutes, undefined, endBy);
      if (at === null && quadrant.get(task.id) === 2) at = firstFit(free, minutes, best);
      if (at === null) at = firstFit(free, minutes);
      return at;
    }
  };
  for (const task of inApproved) place(task, false, true);
  for (const task of byRule) place(task, approved !== null);

  // 5. Fill free best hours with undated important-not-urgent tasks, only when all of Today's
  // tasks fit (a filler never takes time a Today task needs).
  const onTodayIds = new Set(onToday.map((t) => t.id));
  const fillers =
    overflow.length > 0
      ? []
      : tasks
          .filter(
            (t) =>
              !onTodayIds.has(t.id) &&
              !t.deletedAt &&
              !t.completedAt &&
              t.parentId == null &&
              t.dueDate == null &&
              t.startDate == null &&
              quadrantOf(t, now).quadrant === 2,
          )
          .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt) || (a.id < b.id ? -1 : 1));
  for (const task of fillers) {
    const { minutes } = lengthOf(task);
    const free = subtract(work, busy);
    if (!free.some((r) => Math.min(r.end, best.end) > Math.max(r.start, best.start))) break; // best hours full
    const start = firstFit(free, minutes, best);
    if (start === null) continue;
    busy.push({ start, end: start + minutes });
    slots.push(taskSlot(task, start, { fill: true, isNew: approved !== null && !approved.has(task.id) }));
  }

  slots.sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : a.kind === 'meeting' ? -1 : b.kind === 'meeting' ? 1 : 0,
  );
  const freeMinutes = subtract(work, busy).reduce((sum, r) => sum + (r.end - r.start), 0);
  const newTaskIds = approved
    ? [
        ...slots.filter((s): s is TaskSlot<T> => s.kind === 'task' && s.isNew).map((s) => s.task.id),
        ...overflow.filter((t) => !approved.has(t.id)).map((t) => t.id),
      ]
    : [];
  return { date, slots, overflow, newTaskIds, done, freeMinutes, hours };
}

/** Task ids in the plan's current order, then those that don't fit: what "Approve plan" stores. */
export function plannedOrder(result: DayPlanResult): string[] {
  return [
    ...result.slots.filter((s): s is TaskSlot => s.kind === 'task').map((s) => s.task.id),
    ...result.overflow.map((t) => t.id),
  ];
}

/** Whether the owner can move this slot up or down (not at its own start time, pinned or a filler). */
export function canMove(slot: Slot): slot is TaskSlot {
  return slot.kind === 'task' && !slot.fixed && !slot.pinned && !slot.fill;
}

/** Whether a pin at `at` for `minutes` fits inside the work day (else the planner ignores it). */
export function pinFits(at: number, minutes: number, hours: DayPlanResult['hours']): boolean {
  return at >= minutesOf(hours.workStart) && at + minutes <= minutesOf(hours.workEnd);
}

/** Whether the work day is over (nothing more can be planned today). */
export function dayIsOver(result: DayPlanResult, now: Date): boolean {
  return now.getHours() * 60 + now.getMinutes() >= minutesOf(result.hours.workEnd);
}

/**
 * The order to store when the owner moves a task one place up or down among the movable tasks
 * (others keep their relative order), or null when it is already first / last.
 */
export function movedOrder(result: DayPlanResult, taskId: string, direction: 'up' | 'down'): string[] | null {
  const order = plannedOrder(result);
  const movable = new Set(result.slots.filter(canMove).map((s) => s.task.id));
  const positions = order.map((id, i) => (movable.has(id) ? i : -1)).filter((i) => i >= 0);
  const at = positions.findIndex((i) => order[i] === taskId);
  if (at < 0) return null;
  const other = direction === 'up' ? at - 1 : at + 1;
  if (other < 0 || other >= positions.length) return null;
  const next = [...order];
  [next[positions[at]], next[positions[other]]] = [next[positions[other]], next[positions[at]]];
  return next;
}

/** Whether the plan needs (re-)approving: never approved, or tasks arrived since. */
export function needsApproval(result: DayPlanResult, plan: DayPlan | null): boolean {
  if (!plan?.approvedAt || plan.planDate !== result.date) return true;
  return result.newTaskIds.length > 0;
}
