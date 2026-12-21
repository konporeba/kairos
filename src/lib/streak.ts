// The plan streak and the end-of-day wrap-up on the device (S-22). Pure and tested.
//
// The server closes each day (jobs.close_owner_days) and is the record for past days; these are
// the same rules, for today's live progress and for its tests (named like the pgTAP cases, so the
// two copies stay in step):
//   - Planned: every task that had a time slot at an approval of the day (DayPlan.plannedIds),
//     less deleted ones. Q1: those that were Q1 when approved (q1Ids).
//   - Done: completed that day. Hit: approved, every Q1 done, and done ≥ 80% of planned
//     (inclusive); approved with nothing planned is a hit.
//   - Outcome: day off → off; hit → hit (a rest day too); not a work day → rest; else freeze
//     when one is banked, else miss.
//   - Streak: hit +1, miss → 0, the others keep it. Freezes start at 2, max 2; every 5 hits earn
//     one back.
// The wrap-up's lists mirror sync.wrap_up: open tasks due on or before today, and undated tasks
// captured today (unless the owner cleared their start date), move to the next work day; the
// others stay on Today.
import type { DayPlan } from '@/lib/day-plans';
import type { DayPlanResult } from '@/lib/day-plan';
import { newestFirst, type Outcome, type PlanDay } from '@/lib/plan-days';
import { addDays } from '@/lib/postponements';
import { quadrantOf } from '@/lib/priority';
import { isWorkDay, type Settings } from '@/lib/settings';
import { localDay, type Task, todayTasks } from '@/lib/tasks';

/** Freezes banked before the first closed day, and the most that can be banked. */
export const MAX_FREEZES = 2;
/** Hits that earn a freeze back. */
export const HITS_PER_FREEZE = 5;
/** Share of planned tasks that must be done (inclusive). */
export const HIT_PERCENT = 80;

/** The first day on or after `from` that is one of the work days. */
export function nextWorkDay(from: string, workDays: readonly number[]): string {
  const settings = { workDays: workDays.length > 0 ? [...workDays] : [1, 2, 3, 4, 5] };
  let day = from;
  for (let i = 0; i < 7; i++) {
    if (isWorkDay(day, settings)) return day;
    day = addDays(day, 1);
  }
  return from;
}

export type DayProgress = {
  approved: boolean;
  planned: number;
  done: number;
  q1Planned: number;
  q1Done: number;
  /** Would hit the plan if the day closed now. */
  hits: boolean;
};

const dayOf = (iso: string | null) => (iso ? localDay(new Date(iso)) : null);

/** How a day stands against its approved plan (the server's counting). */
export function dayProgress({ plan, tasks, date }: { plan: DayPlan | null; tasks: Task[]; date: string }): DayProgress {
  const own = plan && plan.planDate === date ? plan : null;
  const approved = !!own?.approvedAt;
  const planned = new Set(own?.plannedIds ?? []);
  const q1 = new Set(own?.q1Ids ?? []);
  const live = tasks.filter((t) => planned.has(t.id) && !t.deletedAt);
  const isDone = (t: Task) => dayOf(t.completedAt) === date;
  const done = live.filter(isDone).length;
  const q1Live = live.filter((t) => q1.has(t.id));
  const q1Done = q1Live.filter(isDone).length;
  return {
    approved,
    planned: live.length,
    done,
    q1Planned: q1Live.length,
    q1Done,
    hits: approved && q1Done === q1Live.length && done * 100 >= live.length * HIT_PERCENT,
  };
}

export type StreakState = { streak: number; freezes: number; hitsTowardFreeze: number };

/** Before the first closed day. */
export const START: StreakState = { streak: 0, freezes: MAX_FREEZES, hitsTowardFreeze: 0 };

/** Closes one day: its outcome and the streak state after it (jobs.close_owner_days). */
export function closeDay(
  before: StreakState,
  progress: Pick<DayProgress, 'hits'>,
  day: { workDay: boolean; dayOff: boolean },
): StreakState & { outcome: Outcome } {
  let { streak, freezes, hitsTowardFreeze } = before;
  let outcome: Outcome;
  if (day.dayOff) outcome = 'off';
  else if (progress.hits) outcome = 'hit';
  else if (!day.workDay) outcome = 'rest';
  else if (freezes > 0) {
    outcome = 'freeze';
    freezes -= 1;
  } else outcome = 'miss';

  if (outcome === 'hit') {
    streak += 1;
    hitsTowardFreeze += 1;
    if (hitsTowardFreeze >= HITS_PER_FREEZE) {
      hitsTowardFreeze = 0;
      freezes = Math.min(freezes + 1, MAX_FREEZES);
    }
  } else if (outcome === 'miss') {
    streak = 0;
  }
  return { outcome, streak, freezes, hitsTowardFreeze };
}

/** Where today stands: 'at-risk' = a Q1 task is open; 'on-track' = Q1 done, not yet 80%. */
export type TodayStatus = 'hit' | 'on-track' | 'at-risk' | 'unapproved' | 'rest' | 'off';

export type StreakNow = StreakState & {
  /** The last closed day, if any. */
  last: PlanDay | null;
  today: TodayStatus;
  progress: DayProgress;
  /** The outcome if today closed now (with the freezes banked now). */
  ifClosedNow: Outcome;
};

/** The streak from the closed days, plus today's live standing. */
export function streakNow(
  planDays: PlanDay[],
  progress: DayProgress,
  day: { workDay: boolean; dayOff: boolean },
): StreakNow {
  const last = newestFirst(planDays)[0] ?? null;
  const state: StreakState = last
    ? { streak: last.streak, freezes: last.freezes, hitsTowardFreeze: last.hitsTowardFreeze }
    : START;
  const today: TodayStatus = day.dayOff
    ? 'off'
    : progress.hits
      ? 'hit'
      : !day.workDay
        ? 'rest'
        : !progress.approved
          ? 'unapproved'
          : progress.q1Done < progress.q1Planned
            ? 'at-risk'
            : 'on-track';
  return { ...state, last, today, progress, ifClosedNow: closeDay(state, progress, day).outcome };
}

/** Whether `date` counts as a work day / day off for the streak. */
export function dayKind(date: string, settings: Pick<Settings, 'workDays'>, plan: DayPlan | null) {
  return { workDay: isWorkDay(date, settings), dayOff: !!plan && plan.planDate === date && plan.dayOff };
}

export type WrapUpMove<T extends Task> = { task: T; kind: 'due' | 'start' };

export type WrapUpLists<T extends Task> = {
  /** Completed today. */
  done: T[];
  /** Move to `to`: dated tasks due today or before (due date), undated ones captured today (start date), except a start date the owner cleared. */
  moves: WrapUpMove<T>[];
  /** Open tasks that stay on Today on their own (a start date, no due date on or before today). */
  stays: T[];
  /** The next work day the moves go to. */
  to: string;
};

/** What the wrap-up shows and moves (the same eligibility as the server's sync.wrap_up). */
export function wrapUpLists<T extends Task>(tasks: T[], now: Date, workDays: readonly number[]): WrapUpLists<T> {
  const date = localDay(now);
  const onToday = todayTasks(tasks, now);
  const done: T[] = [];
  const moves: WrapUpMove<T>[] = [];
  const stays: T[] = [];
  for (const task of onToday) {
    if (task.completedAt !== null) {
      done.push(task);
      continue;
    }
    if (task.waitingFor !== null) continue;
    if (task.dueDate != null && task.dueDate <= date) moves.push({ task, kind: 'due' });
    else if (
      task.dueDate == null &&
      task.startDate == null &&
      task.fieldSource.start_date !== 'owner' &&
      dayOf(task.capturedAt) === date
    )
      moves.push({ task, kind: 'start' });
    else stays.push(task);
  }
  return { done, moves, stays, to: nextWorkDay(addDays(date, 1), workDays) };
}

/**
 * What an approval adds to the day's commitments: the stored sets plus every task with a time
 * slot now (fixed, pinned or by rule; not fillers, not "Doesn't fit today"), and the Q1 ones
 * among the tasks this approval adds: a task already planned keeps the quadrant it was approved
 * in. Never removes a task.
 */
export function approvalSets(
  result: Pick<DayPlanResult, 'date' | 'slots'>,
  now: Date,
  stored: DayPlan | null,
): { planned_ids: string[]; q1_ids: string[] } {
  const own = stored && stored.planDate === result.date ? stored : null;
  const slotted = result.slots.flatMap((s) => (s.kind === 'task' && !s.fill ? [s.task] : []));
  const planned = [...(own?.plannedIds ?? [])];
  const q1 = [...(own?.q1Ids ?? [])];
  for (const task of slotted) {
    if (planned.includes(task.id)) continue;
    planned.push(task.id);
    if (quadrantOf(task, now).quadrant === 1 && !q1.includes(task.id)) q1.push(task.id);
  }
  return { planned_ids: planned, q1_ids: q1 };
}

/**
 * What an approved wrap-up moved, from data every device has: the tasks still waiting for the
 * server (wrapMoves, this device only) and the tasks whose due or start date carries the wrap-up's
 * own edit stamp (sync.wrap_up stamps its moves with the change's time, which is also the day
 * plan's wrapped_at stamp). `to` is the day they went to, when known. A task moved again since
 * drops out.
 */
export function wrappedUp<T extends Task>(stored: DayPlan, tasks: T[]): { count: number; to: string | null } {
  const stamp = stored.fieldEditedAt.wrapped_at;
  const at = stamp ? Date.parse(stamp) : NaN;
  const ids = new Set(stored.wrapMoves);
  let to: string | null = null;
  for (const task of tasks) {
    const due = task.fieldEditedAt.due_date;
    const start = task.fieldEditedAt.start_date;
    if (due && Date.parse(due) === at && task.dueDate) {
      ids.add(task.id);
      to ??= task.dueDate;
    } else if (start && Date.parse(start) === at && task.startDate) {
      ids.add(task.id);
      to ??= task.startDate;
    }
  }
  return { count: ids.size, to };
}

/** Minutes before the work day ends that the wrap-up card appears on Today. */
export const WRAP_UP_LEAD_MINUTES = 60;

/** Whether the wrap-up card shows by itself: a work day, not off, from an hour before work end to midnight. */
export function wrapUpDue(now: Date, workEnd: string, day: { workDay: boolean; dayOff: boolean }): boolean {
  if (!day.workDay || day.dayOff) return false;
  const [h, m] = workEnd.split(':').map(Number);
  return now.getHours() * 60 + now.getMinutes() >= h * 60 + m - WRAP_UP_LEAD_MINUTES;
}

const OUTCOME_LABELS: Record<Outcome, string> = {
  hit: '✓ Hit',
  miss: '✗ Missed',
  freeze: '❄ Freeze used',
  rest: 'Rest day',
  off: 'Day off',
};

/** A closed day's outcome, as the history shows it. */
export function outcomeLabel(outcome: Outcome): string {
  return OUTCOME_LABELS[outcome];
}

/** "Q1 2/3 · 6/8 planned" (Q1 left out when there is none). */
export function progressLabel(p: Pick<DayProgress, 'planned' | 'done' | 'q1Planned' | 'q1Done'>): string {
  const q1 = p.q1Planned > 0 ? `Q1 ${p.q1Done}/${p.q1Planned} · ` : '';
  return `${q1}${p.done}/${p.planned} planned`;
}

/** What closing today now would mean, for the wrap-up. */
export function ifClosedLabel(s: Pick<StreakNow, 'today' | 'progress' | 'ifClosedNow' | 'freezes'>): string {
  if (s.today === 'off') return 'Day off: it doesn’t count.';
  if (s.ifClosedNow === 'hit') return 'Hits the plan.';
  if (s.ifClosedNow === 'rest') return 'Rest day: it doesn’t count.';
  const { progress: p } = s;
  const why = !p.approved
    ? 'No approved plan today'
    : [p.q1Done < p.q1Planned ? `${p.q1Planned - p.q1Done} Q1 task${p.q1Planned - p.q1Done === 1 ? '' : 's'} open` : null, `${p.done}/${p.planned} done`]
        .filter(Boolean)
        .join(' · ');
  return s.ifClosedNow === 'freeze'
    ? `Misses: ${why}. Uses a freeze (${s.freezes - 1} left).`
    : `Misses: ${why}. Ends the streak.`;
}
