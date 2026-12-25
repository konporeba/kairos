// The week planner (S-09, FR-022): places tasks into the free time of the next 7 days
// (tomorrow through tomorrow + 6) by the PRD's rules, for the owner to review and approve on the
// Week plan screen. Pure and deterministic, computed on the device like the day plan; rules, no
// LLM. It never changes a task: approving writes each proposed task's start date (the day only,
// as the owner's change); times are a preview, and each morning the day plan re-flows them.
//
// Candidates: open, not deleted, not on Today nor filling today's best hours, no start date (any start date means the day is
// already chosen), and either due inside the window or undated and Q1/Q2 (undated: top-level
// only, like the day plan's fillers).
//
// Each work day starts from its work window minus meetings and tasks fixed at a time (a start
// time, or a due time: `fixedTimeOn`; such a task is never proposed for another day). Then:
//   1. Tasks already given that day (start date, no time; `placeGiven`, shared with the calendar,
//      in the day plan's order), and on the first work day only, today's overflow ("Left from
//      today").
//   2. The owner's draft moves, on the chosen day.
//   3. Dated candidates by Q1, Q2, Q3, Q4 (ties: earlier due date, due time (none last), older
//      capture, id), each on the earliest work day up to its due date with a gap; on the due day
//      it must end by its due time. Q2 tries best hours on all those days first, then any gap.
//      No gap by the deadline: "Doesn't fit this week".
//   4. Undated Q1, earliest gap.
//   5. Undated Q2, best hours only, oldest capture first; one that doesn't fit is not planned.
// Non-work days get no proposed or carried tasks; tasks already given to them still show.
import { dayGaps, type DayGaps, type Range } from '@/lib/day-gaps';
import { type DayPlanResult, endOf, type EstimateLookup, fixedTimeOn, hhmmOf, lengthOf, type MeetingSlot, usableHours } from '@/lib/day-plan';
import { type Meeting, meetingsOn } from '@/lib/meetings';
import { addDays } from '@/lib/postponements';
import { type Quadrant, quadrantOf } from '@/lib/priority';
import { hhmm, isWorkDay, minutesOf, type Settings } from '@/lib/settings';
import { localDay, type Task, todayTasks } from '@/lib/tasks';
import { isWaiting } from '@/lib/waiting';

/** Days the week plan covers, from tomorrow. */
export const WEEK_PLAN_DAYS = 7;

/**
 * The screen's unsaved choices, task id → a day ("YYYY-MM-DD") to move it to, 'out' to leave it
 * out, or 'in' to plan a task left out at the last approval again.
 */
export type WeekDraft = Record<string, string | 'out' | 'in'>;

/** What the week planner needs of the stored approval (see week-plans.ts). */
export type WeekApproval = {
  approvedAt: string | null;
  taskIds: string[];
  leftOut: string[];
  /** First day of the approved window; left-out choices expire once that week has passed. */
  firstDay?: string | null;
};

export type WeekSlotKind = 'kept' | 'carried' | 'moved' | 'proposed';

export type WeekTaskSlot<T extends Task = Task> = {
  kind: WeekSlotKind;
  task: T;
  /** Preview "HH:MM"; empty for a task that found no gap. */
  start: string;
  end: string;
  /** Planned without a length of the owner's: a learned estimate, else the 30-minute default. */
  estimated: boolean;
  /** Minutes it is planned for. */
  minutes: number;
  /** At its own start time that day. */
  fixed: boolean;
  /** One line, fixed wording: "Due Thu 24", "Important · best hours", "Your day"… */
  reason: string;
  /** A candidate that arrived after the last approval. */
  isNew: boolean;
};

export type WeekDay<T extends Task = Task> = {
  date: string;
  workDay: boolean;
  /** Meetings and placed tasks, by start time. */
  slots: (MeetingSlot | WeekTaskSlot<T>)[];
  /** Given this day (kept, carried or moved) but no gap takes them. */
  unslotted: WeekTaskSlot<T>[];
  /** Free minutes left in the work window (0 on a non-work day). */
  freeMinutes: number;
  /** Minutes of the unslotted tasks: how far over the day is. */
  overMinutes: number;
};

export type WeekPlanResult<T extends Task = Task> = {
  days: WeekDay<T>[];
  /** Tasks due in the window that fit nowhere before their deadline. */
  doesntFit: T[];
  /** Candidates the owner left out (now or at the last approval). */
  leftOut: T[];
  /** Shown candidates that arrived after the last approval (none before the first approval). */
  newTaskIds: string[];
  /** Proposed and moved tasks with their day: what Approve writes as start dates. */
  proposals: { taskId: string; day: string }[];
  /** Every candidate considered: what Approve stores as seen. */
  candidateIds: string[];
};

export type WeekPlanInput<T extends Task> = {
  tasks: T[];
  meetings: Meeting[];
  settings: Pick<Settings, 'workStart' | 'workEnd' | 'bestStart' | 'bestEnd' | 'workDays'>;
  /** Today's day plan (its overflow carries to the first work day). */
  today: DayPlanResult<T>;
  stored: WeekApproval | null;
  draft: WeekDraft;
  now: Date;
  /** Learned estimates for tasks without a length (S-19); none by default. */
  estimates?: EstimateLookup;
};

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Thu 24" for a "YYYY-MM-DD". */
export function shortDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()}`;
}

/** The window: tomorrow through tomorrow + 6 (device calendar). */
export function weekPlanDays(now: Date): string[] {
  const tomorrow = addDays(localDay(now), 1);
  return Array.from({ length: WEEK_PLAN_DAYS }, (_, i) => addDays(tomorrow, i));
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpNullsLast(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return cmp(a, b);
}

const byCapture = (a: Task, b: Task) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt) || cmp(a.id, b.id);

/**
 * Places the tasks already given to a future day (start date that day, no time) into its free
 * time, in the day plan's order, so the week screen after approval, the calendar and the
 * morning plan agree: tasks due at a time that day first (earliest), then Q1 → Q4; ties by due
 * date, due time, older capture, id. Each ends by its due time when it can; Q2 tries best hours
 * first; then any gap. Takes the placed time from `gaps`.
 */
export function placeGiven<T extends Task>(
  date: string,
  tasks: T[],
  gaps: DayGaps,
  now: Date,
  quadrant: (t: T) => Quadrant = (t) => quadrantOf(t, now).quadrant,
  length: (t: T) => { minutes: number } = lengthOf(),
): { placed: { task: T; start: number }[]; unplaced: T[] } {
  const dueAt = (t: T) => (t.dueDate === date ? hhmm(t.dueTime) : null);
  const ordered = [...tasks].sort(
    (a, b) =>
      cmpNullsLast(dueAt(a), dueAt(b)) ||
      quadrant(a) - quadrant(b) ||
      cmpNullsLast(a.dueDate, b.dueDate) ||
      cmpNullsLast(hhmm(a.dueTime), hhmm(b.dueTime)) ||
      byCapture(a, b),
  );
  const placed: { task: T; start: number }[] = [];
  const unplaced: T[] = [];
  for (const task of ordered) {
    const { minutes } = length(task);
    const due = dueAt(task);
    let at: number | null = due ? gaps.fit(minutes, { endBy: minutesOf(due) }) : null;
    if (at === null && quadrant(task) === 2) at = gaps.fit(minutes, { best: true });
    if (at === null) at = gaps.fit(minutes);
    if (at === null) {
      unplaced.push(task);
      continue;
    }
    gaps.take({ start: at, end: at + minutes });
    placed.push({ task, start: at });
  }
  return { placed, unplaced };
}

export function buildWeekPlan<T extends Task>(input: WeekPlanInput<T>): WeekPlanResult<T> {
  const { tasks, meetings, settings, today, stored, draft, now } = input;
  const length = lengthOf(input.estimates);
  const dates = weekPlanDays(now);
  const hours = usableHours(settings);
  const work: Range = { start: minutesOf(hours.workStart), end: minutesOf(hours.workEnd) };
  const best: Range = { start: minutesOf(hours.bestStart), end: minutesOf(hours.bestEnd) };
  const approved = stored?.approvedAt ? new Set(stored.taskIds) : null;
  // Left out for the approved week only: once all of its 7 days have passed, plan them again.
  const outStillApplies = !!stored?.approvedAt && (!stored.firstDay || addDays(stored.firstDay, WEEK_PLAN_DAYS) > dates[0]);
  const storedOut = new Set(outStillApplies && stored ? stored.leftOut : []);

  const quadrantCache = new Map<string, Quadrant>();
  const quadrant = (t: T): Quadrant => {
    let q = quadrantCache.get(t.id);
    if (q === undefined) {
      q = quadrantOf(t, now).quadrant;
      quadrantCache.set(t.id, q);
    }
    return q;
  };
  const byPriority = (a: T, b: T) =>
    quadrant(a) - quadrant(b) ||
    cmpNullsLast(a.dueDate, b.dueDate) ||
    cmpNullsLast(hhmm(a.dueTime), hhmm(b.dueTime)) ||
    byCapture(a, b);

  // On Today, or filling today's free best hours in today's plan: today's, not the week's.
  const onToday = new Set([
    ...todayTasks(tasks, now).map((t) => t.id),
    ...today.slots.flatMap((s) => (s.kind === 'task' && s.fill ? [s.task.id] : [])),
  ]);
  // Waiting tasks (S-11) are someone else's work: never planned.
  const open = tasks.filter((t) => !t.completedAt && !t.deletedAt && !onToday.has(t.id) && !isWaiting(t));

  // The days, each from its work window minus meetings and fixed tasks.
  type Day = WeekDay<T> & { gaps: DayGaps };
  const days: Day[] = dates.map((date) => {
    const day: Day = {
      date,
      workDay: isWorkDay(date, settings),
      slots: [],
      unslotted: [],
      freeMinutes: 0,
      overMinutes: 0,
      gaps: dayGaps(work, best),
    };
    for (const m of meetingsOn(meetings, date)) {
      const range = { start: minutesOf(m.startsAt), end: minutesOf(m.endsAt) };
      if (range.end <= range.start) continue;
      day.gaps.take(range);
      day.slots.push({ kind: 'meeting', meeting: m, start: m.startsAt, end: m.endsAt });
    }
    for (const t of open) {
      const at = fixedTimeOn(t, date);
      if (!at) continue;
      const { minutes, estimated } = length(t);
      const start = minutesOf(at);
      day.gaps.take({ start, end: start + minutes });
      day.slots.push({
        kind: 'kept',
        task: t,
        start: at,
        end: endOf(start + minutes),
        estimated,
        minutes,
        fixed: true,
        reason: `At ${at}`,
        isNew: false,
      });
    }
    return day;
  });
  const dayOf = new Map(days.map((d) => [d.date, d]));
  const workDays = days.filter((d) => d.workDay);

  const slotFor = (task: T, kind: WeekSlotKind, reason: string, start: number | null): WeekTaskSlot<T> => {
    const { minutes, estimated } = length(task);
    return {
      kind,
      task,
      start: start === null ? '' : hhmmOf(start),
      end: start === null ? '' : endOf(start + minutes),
      estimated,
      minutes,
      fixed: false,
      reason,
      isNew: false,
    };
  };

  /** Earliest start on `day`: by its due time on its due day, Q2 in best hours first. */
  const fitOn = (day: Day, task: T, strictDue: boolean, bestOnly = false): number | null => {
    const { minutes } = length(task);
    const due = task.dueDate === day.date ? hhmm(task.dueTime) : null;
    const endBy = due ? minutesOf(due) : undefined;
    if (bestOnly) return day.gaps.fit(minutes, { best: true, endBy });
    let at: number | null = null;
    if (endBy !== undefined) at = day.gaps.fit(minutes, { endBy });
    if (at === null && endBy !== undefined && strictDue) return null;
    if (at === null && quadrant(task) === 2) at = day.gaps.fit(minutes, { best: true });
    if (at === null) at = day.gaps.fit(minutes);
    return at;
  };

  const put = (day: Day, task: T, kind: WeekSlotKind, reason: string, start: number | null, isNew = false, taken = false) => {
    const slot = { ...slotFor(task, kind, reason, start), isNew };
    if (start === null) {
      day.unslotted.push(slot);
      return;
    }
    if (!taken) day.gaps.take({ start, end: start + length(task).minutes });
    day.slots.push(slot);
  };

  /** A task given to a day: placed if a gap takes it, else listed as over. */
  const give = (day: Day, task: T, kind: WeekSlotKind, reason: string, isNew = false) =>
    put(day, task, kind, reason, fitOn(day, task, false), isNew);

  // 1. Tasks already given a day (placed as the calendar and the morning plan place them), then
  // today's overflow on the first work day.
  for (const day of days) {
    const kept = open.filter((t) => t.startDate === day.date && !fixedTimeOn(t, day.date));
    const { placed, unplaced } = placeGiven(day.date, kept, day.gaps, now, quadrant, length);
    for (const p of placed) put(day, p.task, 'kept', 'Your day', p.start, false, true);
    for (const t of unplaced) put(day, t, 'kept', 'Your day', null);
  }
  if (workDays.length > 0) {
    for (const t of today.overflow) {
      if (t.completedAt || t.deletedAt) continue;
      give(workDays[0], t, 'carried', 'Left from today');
    }
  }

  // Candidates.
  const window = { first: dates[0], last: dates[dates.length - 1] };
  // A task due at a time is fixed then (`fixedTimeOn`): kept, never proposed for another day.
  const candidates = open.filter(
    (t) =>
      t.startDate == null &&
      !hhmm(t.dueTime) &&
      (t.dueDate != null
        ? t.dueDate >= window.first && t.dueDate <= window.last
        : t.parentId == null && quadrant(t) <= 2),
  );
  const isNew = (t: T) => approved !== null && !approved.has(t.id);
  const proposals: { taskId: string; day: string }[] = [];
  const shown = new Set<string>();
  const leftOut: T[] = [];
  const doesntFit: T[] = [];
  const toPlace: T[] = [];

  // 2. Draft moves (a day outside the window is ignored), and what is left out.
  for (const t of candidates) {
    const choice = draft[t.id];
    if (choice === 'out' || (storedOut.has(t.id) && choice !== 'in' && !(choice && dayOf.has(choice)))) {
      leftOut.push(t);
      shown.add(t.id);
      continue;
    }
    const day = choice ? dayOf.get(choice) : undefined;
    if (!day) {
      toPlace.push(t);
      continue;
    }
    give(day, t, 'moved', 'Moved by you', isNew(t));
    proposals.push({ taskId: t.id, day: day.date });
    shown.add(t.id);
  }

  const propose = (day: Day, t: T, start: number, reason: string) => {
    put(day, t, 'proposed', reason, start, isNew(t));
    proposals.push({ taskId: t.id, day: day.date });
    shown.add(t.id);
  };

  // 3. Dated candidates by priority, earliest work day up to the deadline.
  const dated = toPlace.filter((t) => t.dueDate != null).sort(byPriority);
  for (const t of dated) {
    const until = workDays.filter((d) => d.date <= (t.dueDate as string));
    const time = hhmm(t.dueTime);
    // Q4 (not urgent, not important): the PRD suggests deleting it, so say so.
    const reason = `Due ${shortDay(t.dueDate as string)}${time ? ` by ${time}` : ''}${quadrant(t) === 4 ? ' · consider deleting' : ''}`;
    let placed = false;
    if (quadrant(t) === 2) {
      for (const d of until) {
        const at = fitOn(d, t, true, true);
        if (at !== null) {
          propose(d, t, at, reason);
          placed = true;
          break;
        }
      }
    }
    if (!placed) {
      for (const d of until) {
        const at = fitOn(d, t, true);
        if (at !== null) {
          propose(d, t, at, reason);
          placed = true;
          break;
        }
      }
    }
    if (!placed) {
      doesntFit.push(t);
      shown.add(t.id);
    }
  }

  // 4–5. Undated Q1 to the earliest gap, then undated Q2 into best hours only.
  const undated = toPlace.filter((t) => t.dueDate == null).sort(byCapture);
  for (const t of undated.filter((u) => quadrant(u) === 1)) {
    for (const d of workDays) {
      const at = d.gaps.fit(length(t).minutes);
      if (at !== null) {
        propose(d, t, at, 'Urgent & important');
        break;
      }
    }
  }
  for (const t of undated.filter((u) => quadrant(u) === 2)) {
    for (const d of workDays) {
      const at = d.gaps.fit(length(t).minutes, { best: true });
      if (at !== null) {
        propose(d, t, at, 'Important · best hours');
        break;
      }
    }
  }

  const result: WeekDay<T>[] = days.map(({ gaps, ...day }) => ({
    ...day,
    slots: day.slots.sort((a, b) =>
      a.start < b.start ? -1 : a.start > b.start ? 1 : a.kind === 'meeting' ? -1 : b.kind === 'meeting' ? 1 : 0,
    ),
    freeMinutes: day.workDay ? gaps.freeMinutes() : 0,
    overMinutes: day.unslotted.reduce((sum, s) => sum + length(s.task).minutes, 0),
  }));
  return {
    days: result,
    doesntFit,
    leftOut,
    newTaskIds: candidates.filter((t) => shown.has(t.id) && isNew(t)).map((t) => t.id),
    proposals,
    candidateIds: candidates.map((t) => t.id),
  };
}

/**
 * Whether the week plan needs (re-)approving: never approved, any task proposed (Approve writes
 * every proposal shown, new or not), or new tasks shown since (e.g. one that doesn't fit, so
 * approving records it as seen).
 */
export function needsWeekApproval(result: WeekPlanResult, stored: WeekApproval | null): boolean {
  if (!stored?.approvedAt) return true;
  return result.proposals.length > 0 || result.newTaskIds.length > 0;
}
