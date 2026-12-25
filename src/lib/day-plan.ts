// The day planner (S-05): places today's tasks into time slots between the owner's meetings,
// inside the work day, by the PRD's rules. Pure and deterministic: the Today screen re-runs it
// on every change and every minute, so the plan re-flows on its own. It never changes a task;
// the owner's choices (approved order, pinned times) come from the stored day plan.
//
// Placement (PRD Business Logic):
//   1. Busy: meetings, and tasks at a time today (fixed; kept at their time even when they
//      overlap a meeting, marked as a conflict). A task's time is its start time, or, as in
//      TickTick, its due time on a day it does not start before (`fixedTimeOn`): "dentist 3pm"
//      happens at 3pm, it is not a deadline.
//   2. Pinned tasks at their pinned time (a pin in the past or outside the day is ignored).
//   3. If the plan was approved: the approved order, for tasks still in it.
//   4. The rest by rule: tasks due at a time today that started earlier (earliest first, ending
//      by that time when possible), then Q1, Q2 (best hours first), Q3, Q4; ties keep the Today
//      list's order.
//   5. Time left in the best hours is filled with open, undated important-not-urgent tasks
//      (oldest capture first).
// Each task takes one free gap from now on (it is not split); a task that fits nowhere is
// listed as not fitting. A task without a duration counts as its learned estimate (S-19), else
// 30 minutes. Gaps: day-gaps.ts.
import { dayGaps, overlaps, type Range } from '@/lib/day-gaps';
import type { DayPlan } from '@/lib/day-plans';
import type { Estimate } from '@/lib/estimates';
import { type Meeting, meetingsOn } from '@/lib/meetings';
import { type Quadrant, quadrantOf } from '@/lib/priority';
import { DEFAULT_HOURS, hhmm, minutesOf, type Settings } from '@/lib/settings';
import { type EstimateSource, localDay, type Task, todayTasks } from '@/lib/tasks';
import { isWaiting } from '@/lib/waiting';

/** Minutes a task without a duration is planned for. */
export const DEFAULT_TASK_MINUTES = 30;

/**
 * The time a task is fixed at on `date`, or null: its start time on its start day; else its due
 * time on its due day when it does not start on an earlier day (TickTick's meaning of a task's
 * time). A task over several days with a due time keeps that time as its deadline.
 */
export function fixedTimeOn(task: Pick<Task, 'startDate' | 'startTime' | 'dueDate' | 'dueTime'>, date: string): string | null {
  const start = task.startDate === date ? hhmm(task.startTime) : null;
  if (start) return start;
  if (task.dueDate === date && (task.startDate == null || task.startDate >= date)) return hhmm(task.dueTime);
  return null;
}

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
  /** Planned without a length of the owner's: a learned estimate, else the 30-minute default. */
  estimated: boolean;
  /** Minutes it is planned for. */
  minutes: number;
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
  /** Learned estimates for tasks without a length (S-19); none by default. */
  estimates?: EstimateLookup;
};

/** A task's learned estimate, if any (estimates.ts). */
export type EstimateLookup = (task: Task) => Estimate | null;

const DAY_END = 24 * 60;

export function hhmmOf(minutes: number): string {
  const m = Math.max(0, Math.min(DAY_END - 1, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** End as "HH:MM", with a block reaching midnight shown as 24:00. */
export function endOf(minutes: number): string {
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

/** Minutes the planner gives a task (its duration, else its learned estimate, else 30). */
export function taskMinutes(task: Task, estimates?: EstimateLookup): number {
  return taskLength(task, estimates?.(task)).minutes;
}

/**
 * A task's length in minutes: the owner's duration, else the learned estimate (S-19), else the
 * 30-minute default. `estimated`: not the owner's; `learned`: from the estimate.
 */
export function taskLength(
  task: Task,
  estimate?: Estimate | null,
): { minutes: number; estimated: boolean; learned: boolean } {
  const { minutes, source } = estimateInForce(task, estimate);
  return { minutes, estimated: source !== 'owner', learned: source === 'learned' };
}

/**
 * The length a task is planned with and where it came from: the owner's duration, else the
 * learned estimate (S-19), else the 30-minute default. Stored with a completion (S-26), so
 * reports compare the time taken with what was planned.
 */
export function estimateInForce(
  task: Pick<Task, 'durationMinutes'>,
  estimate?: Estimate | null,
): { minutes: number; source: EstimateSource } {
  if (task.durationMinutes && task.durationMinutes > 0) return { minutes: task.durationMinutes, source: 'owner' };
  if (estimate) return { minutes: estimate.minutes, source: 'learned' };
  return { minutes: DEFAULT_TASK_MINUTES, source: 'default' };
}

/** `taskLength` with a planner's estimates. */
export function lengthOf(estimates?: EstimateLookup) {
  return (task: Task) => taskLength(task, estimates?.(task));
}

export function buildDayPlan<T extends Task>({ tasks, meetings, settings, plan, now, estimates }: PlanInput<T>): DayPlanResult<T> {
  const length = lengthOf(estimates);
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
  const gaps = dayGaps(work, best);

  // 1. Meetings (only those that make sense), then fixed tasks.
  const meetingRanges: Range[] = [];
  for (const m of meetingsOn(meetings, date)) {
    const range = { start: minutesOf(m.startsAt), end: minutesOf(m.endsAt) };
    if (range.end <= range.start) continue;
    meetingRanges.push(range);
    gaps.take(range);
    slots.push({ kind: 'meeting', meeting: m, start: m.startsAt, end: m.endsAt });
  }

  const taskSlot = (task: T, start: number, extra: Partial<TaskSlot<T>> = {}): TaskSlot<T> => {
    const { minutes, estimated } = length(task);
    return {
      kind: 'task',
      task,
      start: hhmmOf(start),
      end: endOf(start + minutes),
      fixed: false,
      pinned: false,
      estimated,
      minutes,
      fill: false,
      isNew: false,
      conflict: false,
      ...extra,
    };
  };

  const fixedRanges: Range[] = [];
  const placed = new Set<string>();
  for (const task of open) {
    const at = fixedTimeOn(task, date);
    if (!at) continue;
    const range = { start: minutesOf(at), end: minutesOf(at) + length(task).minutes };
    const conflict = meetingRanges.some((r) => overlaps(r, range)) || fixedRanges.some((r) => overlaps(r, range));
    fixedRanges.push(range);
    gaps.take(range);
    placed.add(task.id);
    slots.push(taskSlot(task, range.start, { fixed: true, conflict }));
  }

  // 2. Pins: at the pinned time when it is inside the work day and has not ended yet (a task
  // pinned at 10:00 stays there while the owner works on it).
  for (const task of open) {
    if (placed.has(task.id)) continue;
    const pin = hhmm(todayPlan?.pins[task.id]);
    if (!pin) continue;
    const range = { start: minutesOf(pin), end: minutesOf(pin) + length(task).minutes };
    if (!pinFits(range.start, range.end - range.start, hours) || range.end <= nowMin) continue;
    const conflict = gaps.clashes(range);
    gaps.take(range);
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
    const { minutes } = length(task);
    const start = (inOrder ? pick(after) : null) ?? pick();
    if (start === null) {
      overflow.push(task);
      return;
    }
    if (inOrder) after = start;
    gaps.take({ start, end: start + minutes });
    slots.push(taskSlot(task, start, { isNew }));

    function pick(from?: number): number | null {
      const due = dueAt(task);
      const endBy = due ? minutesOf(due) : undefined;
      let at: number | null = null;
      if (endBy !== undefined) at = gaps.fit(minutes, { endBy, from });
      if (at === null && quadrant.get(task.id) === 2) at = gaps.fit(minutes, { best: true, from });
      if (at === null) at = gaps.fit(minutes, { from });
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
              !isWaiting(t) &&
              quadrantOf(t, now).quadrant === 2,
          )
          .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt) || (a.id < b.id ? -1 : 1));
  for (const task of fillers) {
    const { minutes } = length(task);
    if (!gaps.hasBestTime()) break; // best hours full
    const start = gaps.fit(minutes, { best: true });
    if (start === null) continue;
    gaps.take({ start, end: start + minutes });
    slots.push(taskSlot(task, start, { fill: true, isNew: approved !== null && !approved.has(task.id) }));
  }

  slots.sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : a.kind === 'meeting' ? -1 : b.kind === 'meeting' ? 1 : 0,
  );
  const freeMinutes = gaps.freeMinutes();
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
