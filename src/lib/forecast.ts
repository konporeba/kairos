// Ready-by forecast (S-20, FR-025): when a task will be ready, as a good-case and a bad-case day
// with a confidence level. Pure and deterministic, computed on the device; it never changes a task.
//
// It simulates day by day, in minutes rather than gaps, so long work spreads over days (the
// planners never split a task). Each day's free time goes to the work ahead first, then to the
// task; the task is ready on the day its effort is used up.
//   Good case: usual (median) times and all the free time.
//   Bad case: long (75%) times, and 20% of each day kept for new work.
//
// Work ahead: Today's plan; tasks given a later day, from that day on; open tasks in a higher
// quadrant; and tasks in the same quadrant with a due date. Undated tasks in the same quadrant
// don't count: nobody is waiting for them. A task on Today only waits for what is before it in
// today's plan; the rest can only delay it from tomorrow on.
import { subtract } from '@/lib/day-gaps';
import { type DayPlanResult, type EstimateLookup, plannedOrder, taskLength, usableHours } from '@/lib/day-plan';
import type { DayPlan } from '@/lib/day-plans';
import { KEPT_DAYS, type Meeting, meetingsOn } from '@/lib/meetings';
import { dayCapacity, type OverloadInput } from '@/lib/overload';
import { addDays, daysBetween } from '@/lib/postponements';
import { quadrantOf } from '@/lib/priority';
import { hhmm, isWorkDay, minutesOf } from '@/lib/settings';
import { localDay, type Task } from '@/lib/tasks';
import { runMinutes, type TimeEntry } from '@/lib/time-entries';
import { isWaiting } from '@/lib/waiting';

/** Days the forecast looks ahead, today included. */
export const HORIZON_DAYS = 56;
/** Share of each day the bad case keeps for work that hasn't arrived yet. */
export const NEW_WORK_SHARE = 0.2;
/** Bad-case length of a task with no history, as a multiple of its usual length. */
export const UNKNOWN_SPREAD = 1.5;
/** Least effort left on an open task, however much time was logged on it. */
export const MIN_REMAINING = 15;
/** High confidence: at least this many similar tasks, at most this far away and this wide. */
export const HIGH_SAMPLES = 8;
export const HIGH_WORK_DAYS = 5;
export const HIGH_SPREAD = 2;
/** Low confidence beyond this many work days. */
export const LOW_WORK_DAYS = 10;

export type Confidence = 'high' | 'medium' | 'low';

export type ForecastRange = {
  kind: 'range';
  /** Good case and bad case, "YYYY-MM-DD"; late is never before early. */
  early: string;
  late: string;
  confidence: Confidence;
  /** One short line: what limits (or supports) the confidence. */
  reason: string;
};

export type Forecast =
  | ForecastRange
  /** The bad case is past the horizon; `early` is null when the good case is too. */
  | { kind: 'too-far'; early: string | null }
  /** Someone else has to act first (S-11). */
  | { kind: 'waiting'; name: string };

export type ForecastInput<T extends Task = Task> = {
  tasks: T[];
  meetings: Meeting[];
  settings: OverloadInput<T>['settings'];
  dayPlans: DayPlan[];
  timeEntries: TimeEntry[];
  /** Today's day plan: its free time, and its tasks as the first work ahead. */
  today: DayPlanResult<T>;
  now: Date;
  estimates?: EstimateLookup;
};

/** Effort left in minutes, and how well the length is known. */
type Effort = {
  good: number;
  bad: number;
  /** Similar tasks behind the length: Infinity for the owner's own, 0 when nothing is known. */
  samples: number;
};

export type ForecastContext = {
  now: Date;
  /** The days looked at, from today. */
  days: string[];
  /** Free minutes of day `i`. */
  capacity: (i: number) => number;
  /** False when no recent day with meetings tells what a usual day looks like. */
  meetingsKnown: boolean;
  /** A work day that is not a day off. */
  works: (date: string) => boolean;
  openSubtasks: (parentId: string) => Task[];
  effort: (task: Task) => Effort;
  /** Today's tasks in plan order, without best-hours fillers. */
  todayOrder: Task[];
  onToday: Set<string>;
  /** Open tasks not on Today that take the owner's time and are not fixed at a time. */
  later: Task[];
};

const roundUp5 = (minutes: number) => Math.ceil((minutes - 1e-6) / 5) * 5;

/** A start time on a later day keeps its own slot: `dayCapacity` already takes it out. */
const fixedLater = (task: Task, today: string) => task.startDate !== null && task.startDate > today && hhmm(task.startTime) !== null;

/** What every forecast shares; build it once per change of tasks, meetings or time. */
export function buildForecastContext<T extends Task>(input: ForecastInput<T>): ForecastContext {
  const { tasks, meetings, settings, dayPlans, timeEntries, today: plan, now, estimates } = input;
  const today = localDay(now);
  const days = Array.from({ length: HORIZON_DAYS }, (_, i) => addDays(today, i));

  const off = new Set(dayPlans.filter((p) => p.dayOff).map((p) => p.planDate));
  const works = (date: string) => isWorkDay(date, settings) && !off.has(date);

  // The usual meeting load: average minutes inside the work window, over recent work days that
  // had any meeting (a day without one may just not have been imported).
  const hours = usableHours(settings);
  const window = { start: minutesOf(hours.workStart), end: minutesOf(hours.workEnd) };
  const loads: number[] = [];
  for (let n = 1; n <= KEPT_DAYS; n++) {
    const date = addDays(today, -n);
    if (!isWorkDay(date, settings)) continue;
    const busy = meetingsOn(meetings, date)
      .map((m) => ({ start: minutesOf(m.startsAt), end: minutesOf(m.endsAt) }))
      .filter((r) => r.end > r.start);
    if (busy.length === 0) continue;
    const free = subtract(window, busy).reduce((sum, r) => sum + (r.end - r.start), 0);
    loads.push(window.end - window.start - free);
  }
  const usualLoad = loads.length > 0 ? Math.round(loads.reduce((a, b) => a + b, 0) / loads.length) : 0;

  // Today's free time: what the plan leaves, plus its tasks' slots as far as they are still ahead
  // (a task set for earlier today and still open holds time that is gone). Only free work time
  // counts, once: a slot after work, during a meeting or over another task gives no capacity.
  // `ownTime` keeps those minutes, which that task has to itself.
  let freeToday = plan.freeMinutes;
  const ownTime = new Map<string, number>();
  if (works(today)) {
    const nowMinute = now.getHours() * 60 + now.getMinutes() + (now.getSeconds() > 0 ? 1 : 0);
    const taken = meetingsOn(meetings, today).map((m) => ({ start: minutesOf(m.startsAt), end: minutesOf(m.endsAt) }));
    for (const s of plan.slots) {
      if (s.kind !== 'task') continue;
      const start = minutesOf(s.start);
      const ahead = { start: Math.max(start, nowMinute), end: start + s.minutes };
      if (ahead.end <= ahead.start) continue;
      const inWork = { start: Math.max(ahead.start, window.start), end: Math.min(ahead.end, window.end) };
      const free = subtract(inWork, taken).reduce((sum, r) => sum + (r.end - r.start), 0);
      freeToday += free;
      ownTime.set(s.task.id, ahead.end - ahead.start - free);
      taken.push(ahead);
    }
  }

  const capacities = new Map<number, number>();
  const capacity = (i: number): number => {
    let free = capacities.get(i);
    if (free === undefined) {
      const date = days[i];
      if (!works(date)) free = 0;
      else if (i === 0) free = freeToday;
      else {
        free = dayCapacity(date, { tasks, meetings, settings, plan: null, now, estimates });
        if (meetingsOn(meetings, date).length === 0) free = Math.max(0, free - usualLoad);
      }
      capacities.set(i, free);
    }
    return free;
  };

  const logged = new Map<string, number>();
  for (const e of timeEntries) logged.set(e.taskId, (logged.get(e.taskId) ?? 0) + runMinutes(e));
  const loggedOn = (id: string) => logged.get(id) ?? 0;

  const children = new Map<string, Task[]>();
  for (const t of tasks) {
    if (t.parentId == null || t.parentId === t.id || t.deletedAt) continue;
    const own = children.get(t.parentId);
    if (own) own.push(t);
    else children.set(t.parentId, [t]);
  }
  const openSubtasks = (parentId: string) => (children.get(parentId) ?? []).filter((t) => !t.completedAt);

  const efforts = new Map<string, Effort>();
  const left = (minutes: number, spent: number) => Math.max(MIN_REMAINING, minutes - spent);
  /** `spent`: minutes already logged. `reserved`: minutes with a time of their own, outside the capacity. */
  const single = (task: Task, spent: number, reserved = ownTime.get(task.id) ?? 0): Effort => {
    const estimate = estimates?.(task) ?? null;
    const { minutes, estimated, learned } = taskLength(task, estimate);
    const spread = estimate ? Math.max(1, estimate.high / estimate.minutes) : UNKNOWN_SPREAD;
    return {
      good: Math.max(0, left(minutes, spent) - reserved),
      bad: Math.max(0, left(roundUp5(minutes * spread), spent) - reserved),
      samples: !estimated ? Infinity : learned && estimate ? estimate.count : 0,
    };
  };
  const effort = (task: Task): Effort => {
    let result = efforts.get(task.id);
    if (result) return result;
    // The owner's length covers the whole family; otherwise the open subtasks add up. Subtasks
    // are one level deep, and a waiting one is someone else's work.
    const parts = task.durationMinutes ? [] : openSubtasks(task.id).filter((t) => !isWaiting(t));
    if (parts.length > 0) {
      // One set at a time on a later day adds no effort: that day's capacity already leaves it out.
      const each = parts.map((t) => ({ ...single(t, loggedOn(t.id)), reserved: fixedLater(t, today) }));
      const sum = (key: 'good' | 'bad') => {
        const total = each.reduce((minutes, e) => (e.reserved ? minutes : minutes + e[key]), 0);
        return total > 0 ? left(total, loggedOn(task.id)) : 0;
      };
      result = { good: sum('good'), bad: sum('bad'), samples: Math.min(...each.map((e) => e.samples)) };
    } else {
      // The part of the owner's length that a subtask does in a time of its own is not needed again.
      const family = task.durationMinutes ? (children.get(task.id) ?? []) : [];
      const reserved = (t: Task) => {
        if (t.completedAt || isWaiting(t)) return 0;
        const minutes = fixedLater(t, today) ? taskLength(t, estimates?.(t)).minutes : (ownTime.get(t.id) ?? 0);
        return Math.max(0, minutes - loggedOn(t.id));
      };
      const spent = family.reduce((total, t) => total + loggedOn(t.id), loggedOn(task.id));
      result = single(task, spent, family.reduce((total, t) => total + reserved(t), ownTime.get(task.id) ?? 0));
    }
    efforts.set(task.id, result);
    return result;
  };

  const fillers = new Set(plan.slots.flatMap((s) => (s.kind === 'task' && s.fill ? [s.task.id] : [])));
  const byId = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  const todayOrder = plannedOrder(plan)
    .filter((id) => !fillers.has(id))
    .map((id) => byId.get(id))
    .filter((t): t is Task => t !== undefined && !t.completedAt && !t.deletedAt);
  const onToday = new Set(todayOrder.map((t) => t.id));
  const later = tasks.filter(
    (t) => !t.completedAt && !t.deletedAt && !isWaiting(t) && !onToday.has(t.id) && !fixedLater(t, today),
  );

  return { now, days, capacity, meetingsKnown: loads.length > 0, works, openSubtasks, effort, todayOrder, onToday, later };
}

/** What a task is ordered by inside its quadrant: the day it is due ("YYYY-MM-DD"), or null. */
export type DueOf = (task: Task) => string | null;

const ownDue: DueOf = (task) => task.dueDate;

/** The planner's order inside a quadrant: due date, due time (none last), older capture, id. */
function dueBefore(a: Task, b: Task, dueOf: DueOf): boolean {
  const [ad, bd] = [dueOf(a), dueOf(b)];
  if (ad !== bd) return ad !== null && (bd === null || ad < bd);
  // A due time belongs to the task's own due date.
  const at = (ad === a.dueDate ? hhmm(a.dueTime) : null) ?? '99:99';
  const bt = (bd === b.dueDate ? hhmm(b.dueTime) : null) ?? '99:99';
  if (at !== bt) return at < bt;
  const captured = Date.parse(a.capturedAt) - Date.parse(b.capturedAt);
  return captured !== 0 ? captured < 0 : a.id < b.id;
}

/** Work and the day index it starts to count from. */
type Work = { task: Task; from: number };

/** Work ahead of any of `targets`, each task once, from its earliest day. */
function workAhead(targets: readonly Task[], ctx: ForecastContext, dueOf: DueOf = ownDue): Work[] {
  const today = ctx.days[0];
  const family = new Set<string>();
  const own = targets.map((task) => {
    family.add(task.id);
    if (task.parentId) family.add(task.parentId);
    for (const t of ctx.openSubtasks(task.id)) family.add(t.id);
    return { task, due: dueOf(task), quadrant: quadrantOf(task, ctx.now).quadrant, isOnToday: ctx.onToday.has(task.id) };
  });
  const ahead: Work[] = [];

  // Everything on Today is ahead of a task that isn't; otherwise what comes before the last one that is.
  const last = own.every((o) => o.isOnToday)
    ? ctx.todayOrder.findLastIndex((t) => own.some((o) => o.task.id === t.id))
    : ctx.todayOrder.length;
  for (const t of ctx.todayOrder.slice(0, last)) {
    if (!family.has(t.id)) ahead.push({ task: t, from: 0 });
  }
  for (const t of ctx.later) {
    if (family.has(t.id)) continue;
    const given = t.startDate !== null && t.startDate > today;
    const q = quadrantOf(t, ctx.now).quadrant;
    const dated = dueOf(t) !== null;
    const before = own.filter(
      (o) => given || q < o.quadrant || (q === o.quadrant && dated && (o.due === null || dueBefore(t, o.task, dueOf))),
    );
    if (before.length === 0) continue;
    // Today's plan is settled: other work can only delay a task on Today from tomorrow on.
    const from = given ? daysBetween(today, t.startDate as string) : 0;
    ahead.push({ task: t, from: before.every((o) => o.isOnToday) ? Math.max(1, from) : from });
  }
  // A counted parent's effort already covers its subtasks.
  const counted = new Set(ahead.map((a) => a.task.id));
  return ahead.filter((a) => a.task.parentId == null || a.task.parentId === a.task.id || !counted.has(a.task.parentId));
}

/** Minutes arriving on each day index. */
function arrivals(work: readonly { from: number; minutes: number }[]): Map<number, number> {
  const byDay = new Map<number, number>();
  for (const w of work) byDay.set(w.from, (byDay.get(w.from) ?? 0) + w.minutes);
  return byDay;
}

/** The day index all of `own` is ready on, after the work ahead, or null past the horizon. */
function readyOn(
  which: 'good' | 'bad',
  own: readonly { from: number; effort: Pick<Effort, 'good' | 'bad'> }[],
  ahead: readonly Work[],
  ctx: ForecastContext,
): number | null {
  const others = arrivals(ahead.map((a) => ({ from: a.from, minutes: ctx.effort(a.task)[which] })));
  const mine = arrivals(own.map((o) => ({ from: o.from, minutes: o.effort[which] })));
  const last = Math.max(0, ...own.map((o) => o.from));
  let queue = 0;
  let left = 0;
  for (let i = 0; i < ctx.days.length; i++) {
    queue += others.get(i) ?? 0;
    left += mine.get(i) ?? 0;
    let free = ctx.capacity(i);
    if (which === 'bad') free = Math.floor(free * (1 - NEW_WORK_SHARE));
    const used = Math.min(queue, free);
    queue -= used;
    left = Math.max(0, left - (free - used));
    if (i >= last && left <= 0) return i;
  }
  return null;
}

/** The day index a task can start on: its own start date or the latest one of its open subtasks. */
function startOf(task: Task, ctx: ForecastContext): number {
  const today = ctx.days[0];
  const starts = [task, ...ctx.openSubtasks(task.id).filter((t) => !isWaiting(t))].map((t) => t.startDate ?? today);
  return Math.max(0, ...starts.map((d) => daysBetween(today, d)));
}

/** When a group of tasks is all done, "YYYY-MM-DD"; null past the horizon. */
export type GroupForecast = { early: string | null; late: string | null };

/**
 * When all of `members` will be done (a project, S-25). They are open, wait on nobody, and none
 * is a subtask of another. `dueOf` says what each task is ordered by: with the project's deadline
 * in it, work of a project due sooner goes first, so two projects never claim the same hours.
 */
export function forecastGroup(members: readonly Task[], ctx: ForecastContext, dueOf: DueOf = ownDue): GroupForecast {
  const today = ctx.days[0];
  const own = members.map((task) => {
    // Set at a time on a later day, or today when today has no work time: its slot is its own.
    const slotted = fixedLater(task, today) || (task.startDate === today && hhmm(task.startTime) !== null && !ctx.works(today));
    return slotted
      ? { from: daysBetween(today, task.startDate as string), effort: { good: 0, bad: 0 } }
      : { from: startOf(task, ctx), effort: ctx.effort(task) };
  });
  const ahead = workAhead(members, ctx, dueOf);
  const early = readyOn('good', own, ahead, ctx);
  const late = early === null ? null : readyOn('bad', own, ahead, ctx);
  return { early: early === null ? null : ctx.days[early], late: late === null ? null : ctx.days[late] };
}

/** When `task` will be ready; null for a completed or deleted task. */
export function forecastFor(task: Task, ctx: ForecastContext): Forecast | null {
  if (task.completedAt || task.deletedAt) return null;
  if (isWaiting(task)) return { kind: 'waiting', name: task.waitingFor ?? '' };

  const today = ctx.days[0];
  let early: number | null;
  let late: number | null;
  if (hhmm(task.startTime) && task.startDate !== null && task.startDate >= today) {
    // At its own set time: that day, whatever else there is.
    const at = daysBetween(today, task.startDate);
    early = late = at < HORIZON_DAYS ? at : null;
  } else {
    const own = [{ from: startOf(task, ctx), effort: ctx.effort(task) }];
    const ahead = workAhead([task], ctx);
    early = readyOn('good', own, ahead, ctx);
    late = early === null ? null : readyOn('bad', own, ahead, ctx);
  }
  if (early === null || late === null) return { kind: 'too-far', early: early === null ? null : ctx.days[early] };
  return { kind: 'range', early: ctx.days[early], late: ctx.days[late], ...confidenceOf(task, early, late, ctx) };
}

/**
 * A per-task lookup that prepares its context on the first question and remembers each answer.
 * `input` is only called then, so a screen that asks for nothing pays for nothing.
 */
export function forecastLookup<T extends Task>(input: () => ForecastInput<T>): (task: Task) => Forecast | null {
  let context: ForecastContext | null = null;
  const answers = new Map<Task, Forecast | null>();
  return (task) => {
    let answer = answers.get(task);
    if (answer === undefined) {
      context ??= buildForecastContext(input());
      answer = forecastFor(task, context);
      answers.set(task, answer);
    }
    return answer;
  };
}

function confidenceOf(task: Task, early: number, late: number, ctx: ForecastContext): { confidence: Confidence; reason: string } {
  const workDays = (after: number, through: number) => ctx.days.slice(after + 1, through + 1).filter(ctx.works).length;
  const { samples } = ctx.effort(task);
  const away = workDays(0, late);
  const waiting = ctx.openSubtasks(task.id).find(isWaiting);
  const known = samples === Infinity ? 'your own length' : `from ${samples} similar tasks`;

  if (waiting) return { confidence: 'low', reason: `a subtask waits for ${waiting.waitingFor}` };
  if (samples === 0) return { confidence: 'low', reason: 'no similar tasks timed yet' };
  if (away > LOW_WORK_DAYS) return { confidence: 'low', reason: `more than ${LOW_WORK_DAYS} work days away` };

  let confidence: Confidence = 'medium';
  let reason: string;
  if (samples < HIGH_SAMPLES) reason = `only ${samples} similar tasks timed`;
  else if (away > HIGH_WORK_DAYS) reason = `more than ${HIGH_WORK_DAYS} work days away`;
  else if (workDays(early, late) > HIGH_SPREAD) reason = 'a wide range';
  else {
    confidence = 'high';
    reason = known;
  }
  // Later days are guesswork when no recent day shows how much of it meetings take.
  if (!ctx.meetingsKnown && late > 0) {
    return { confidence: confidence === 'high' ? 'medium' : 'low', reason: 'no recent meetings to judge your free time' };
  }
  return { confidence, reason };
}
