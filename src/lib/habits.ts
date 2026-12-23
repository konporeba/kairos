// Habits (S-24, FR-015): check-ins and streaks. Two synced kinds of data, written only by the
// owner (the server's sync.apply_habit_change / apply_habit_checkin_change have the same rules):
//   - habit: a name, a daily target (check-ins a day needs; 1 = a single tap), an optional
//     reminder time, and a dated schedule list. Each entry applies from its `from` day until the
//     next one's, so an edit (an entry dated today) never re-judges the past; archiving appends a
//     'paused' entry. Each entry carries the daily target in force on its days, so a target edit
//     starts an entry too; the habit's own target is the latest one, the fallback for an entry
//     without its own.
//   - habit_checkin: one row per habit and day, on an id every device computes the same, so two
//     offline devices checking in on one day write to one row. Its count merges by the later edit.
//
// Streaks are worked out here, never stored: a check-in may be filled in up to 7 days later, so
// a stored streak would go stale. The rules (pinned by habits.test.ts):
//   - Done on a day: count >= the target in force that day (targetOn).
//   - Day habits (daily, weekdays): each day up to yesterday is judged — done → hit (on any day,
//     scheduled or not, like a hit on an S-22 rest day); not done and not scheduled, paused or a
//     day off → skip; not done and scheduled → freeze when one is banked, else miss. Today counts
//     once done and is never a miss.
//   - Weekly habits (N× a week): Mon–Sun weeks whose Sunday (today, for this week) falls under a
//     weekly entry are judged as one week. Quota: that entry's per_week less the week's days off.
//     Done days >= quota (> 0) → hit, already during the week. A finished week below quota →
//     freeze, else miss — but only when the weekly entry was in force from the week's Monday; a
//     week it started in can hit but never miss. Quota 0 → skip.
//   - Streak: hit +1, miss → 0, freeze and skip keep it. Freezes as the plan streak's (S-22):
//     2 banked at the start, at most 2, one earned back every 5 hits.
import { type DayPlan, stableId } from '@/lib/day-plans';
import type { PlanDay } from '@/lib/plan-days';
import { addDays } from '@/lib/postponements';
import { hhmm } from '@/lib/settings';
import { HITS_PER_FREEZE, MAX_FREEZES } from '@/lib/streak';
import { type EntityDef, type ServerRow, type Source, wins } from '@/lib/sync-model';

export type ScheduleKind = 'daily' | 'weekdays' | 'weekly' | 'paused';

/** One dated schedule entry, in the server's shape. */
export type HabitSchedule = {
  /** "YYYY-MM-DD": the first day it applies. */
  from: string;
  kind: ScheduleKind;
  /** Weekdays only: ISO weekdays 1 (Mon) … 7 (Sun), sorted, distinct, non-empty. */
  days?: number[];
  /** Weekly only: check-in days a week needs, 1–7. */
  per_week?: number;
  /** Check-ins a day needs on its days, 1–20 (else the habit's own target). Never on a paused entry. */
  target?: number;
  /** Paused only: the schedule it paused, which Unarchive brings back. */
  resume?: Omit<HabitSchedule, 'from' | 'resume'>;
};

export type Habit = {
  id: string;
  name: string;
  target: number;
  /** "HH:MM", or null for no reminder. */
  reminderTime: string | null;
  /** Sorted by `from`, never empty. */
  schedules: HabitSchedule[];
  sortOrder: number;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type HabitFields = Partial<{
  name: string;
  target: number;
  reminder_time: string | null;
  schedules: HabitSchedule[];
  sort_order: number;
  deleted_at: string | null;
}>;

export type HabitCheckin = {
  id: string;
  habitId: string;
  /** "YYYY-MM-DD" */
  day: string;
  /** Check-ins that day, 0–99; 0 = undone. */
  count: number;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type HabitCheckinFields = Partial<{ habit_id: string; day: string; count: number }>;

export const NAME_MAX = 80;
export const MAX_TARGET = 20;
export const MAX_COUNT = 99;
/** Days before today a check-in can still be made or changed. */
export const CHECKIN_DAYS_BACK = 7;
const MAX_ENTRIES = 100;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// --- Values as the server keeps them -----------------------------------------------------------

/** A habit name trimmed and cut to 80 characters; null when empty. */
export function habitName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().slice(0, NAME_MAX).trim();
  return name ? name : null;
}

/** A whole number in lo..hi, else null. */
function intIn(value: unknown, lo: number, hi: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= lo && value <= hi ? value : null;
}

const isDate = (value: unknown): value is string =>
  typeof value === 'string' && DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/**
 * The schedule list as the server stores it (sync.habit_schedules): valid entries only, sorted by
 * `from`, one per `from` (the last given wins), at most the newest 100; null when none is valid.
 */
export function normaliseSchedules(value: unknown): HabitSchedule[] | null {
  if (!Array.isArray(value)) return null;
  const byFrom = new Map<string, HabitSchedule>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { from, kind, resume } = entry as Record<string, unknown>;
    if (!isDate(from)) continue;
    if (kind === 'paused') {
      const shape = shapeFrom(resume);
      byFrom.set(from, shape ? { from, kind, resume: shape } : { from, kind });
      continue;
    }
    const shape = shapeFrom(entry);
    if (shape) byFrom.set(from, { from, ...shape });
  }
  if (byFrom.size === 0) return null;
  return [...byFrom.values()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)).slice(-MAX_ENTRIES);
}

/**
 * One schedule shape as the server keeps it (sync.habit_schedule_shape), never paused, with its
 * target when valid; null when invalid.
 */
function shapeFrom(value: unknown): Omit<HabitSchedule, 'from' | 'resume'> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, days, per_week, target } = value as Record<string, unknown>;
  let shape: Omit<HabitSchedule, 'from' | 'resume'> | null = null;
  if (kind === 'daily') shape = { kind };
  else if (kind === 'weekdays') {
    if (!Array.isArray(days)) return null;
    const valid = [...new Set(days.filter((d): d is number => intIn(d, 1, 7) !== null))].sort((a, b) => a - b);
    shape = valid.length > 0 ? { kind, days: valid } : null;
  } else if (kind === 'weekly') {
    const n = intIn(per_week, 1, 7);
    shape = n === null ? null : { kind, per_week: n };
  }
  if (!shape) return null;
  const t = intIn(target, 1, MAX_TARGET);
  return t === null ? shape : { ...shape, target: t };
}

const countOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_COUNT, Math.max(0, Math.round(value))) : null;

/** Whether a habit change's value is one the server would apply (else the field is left as it is). */
function validHabitValue(field: string, value: unknown): boolean {
  switch (field) {
    case 'name':
      return habitName(value) !== null;
    case 'target':
      return intIn(value, 1, MAX_TARGET) !== null;
    case 'reminder_time':
      return value === null || value === undefined || hhmm(value) !== null;
    case 'schedules':
      return normaliseSchedules(value) !== null;
    case 'sort_order':
      return intIn(value, -1_000_000_000, 1_000_000_000) !== null;
    default:
      return true;
  }
}

export const habitEntity: EntityDef<Habit> = {
  name: 'habit',
  table: 'habits',
  columns: 'id, name, target, reminder_time, schedules, sort_order, deleted_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    name: habitName(row.name) ?? 'Habit',
    target: intIn(row.target, 1, MAX_TARGET) ?? 1,
    reminderTime: row.reminder_time == null ? null : hhmm(row.reminder_time),
    schedules: normaliseSchedules(row.schedules) ?? [],
    sortOrder: intIn(row.sort_order, -1_000_000_000, 1_000_000_000) ?? 0,
    deletedAt: (row.deleted_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: {
    name: 'name',
    target: 'target',
    reminder_time: 'reminderTime',
    schedules: 'schedules',
    sort_order: 'sortOrder',
    deleted_at: 'deletedAt',
  },
  create: (id, fields) => {
    const name = habitName(fields.name);
    const schedules = normaliseSchedules(fields.schedules);
    if (!name || !schedules) return null;
    return {
      id,
      name,
      target: intIn(fields.target, 1, MAX_TARGET) ?? 1,
      reminderTime: fields.reminder_time == null ? null : hhmm(fields.reminder_time),
      schedules,
      sortOrder: intIn(fields.sort_order, -1_000_000_000, 1_000_000_000) ?? 0,
      deletedAt: (fields.deleted_at as string | null | undefined) ?? null,
    };
  },
  // Like the server: the owner only; the later edit wins; an invalid value leaves the field.
  mayApply(habit, field, change, fields) {
    if (change.source !== 'owner') return false;
    if (!validHabitValue(field, fields[field])) return false;
    return wins(change.edited_at, change.source, habit.fieldEditedAt[field], habit.fieldSource[field]);
  },
  normalise: (habit) => {
    const name = habitName(habit.name) ?? habit.name;
    const target = intIn(habit.target, 1, MAX_TARGET) ?? 1;
    const reminderTime = habit.reminderTime == null ? null : hhmm(habit.reminderTime);
    const schedules = normaliseSchedules(habit.schedules) ?? habit.schedules;
    const same =
      name === habit.name &&
      target === habit.target &&
      reminderTime === habit.reminderTime &&
      JSON.stringify(schedules) === JSON.stringify(habit.schedules);
    return same ? habit : { ...habit, name, target, reminderTime, schedules };
  },
  // A few small rows: keep them all.
  keep: () => true,
  fullFetchFilters: () => [],
};

/** The id of a habit's check-in for a day, the same on every device (sync.habit_checkin_id). */
export function habitCheckinId(ownerId: string, habitId: string, day: string): string {
  return stableId(`${ownerId}|habit_checkin|${habitId}|${day}`);
}

export const habitCheckinEntity: EntityDef<HabitCheckin> = {
  name: 'habit_checkin',
  table: 'habit_checkins',
  columns: 'id, habit_id, day, count, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    habitId: row.habit_id as string,
    day: row.day as string,
    count: countOf(row.count) ?? 0,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { count: 'count' },
  create: (id, fields) => {
    if (typeof fields.habit_id !== 'string' || !isDate(fields.day)) return null;
    return { id, habitId: fields.habit_id, day: fields.day, count: countOf(fields.count) ?? 1 };
  },
  // Like the server: the owner only; a habit and day never change; the later count wins.
  mayApply(checkin, field, change, fields) {
    if (change.source !== 'owner' || field !== 'count' || countOf(fields.count) === null) return false;
    return wins(change.edited_at, change.source, checkin.fieldEditedAt[field], checkin.fieldSource[field]);
  },
  normalise: (checkin) => {
    const count = countOf(checkin.count) ?? 0;
    return count === checkin.count ? checkin : { ...checkin, count };
  },
  // One small row per habit and day: keep them all, so streaks are complete.
  keep: () => true,
  fullFetchFilters: () => [],
};

// --- Calendar helpers -------------------------------------------------------------------------

/** ISO weekday of a "YYYY-MM-DD": 1 (Mon) … 7 (Sun). */
export function isoWeekday(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
}

/** The Monday of a day's Mon–Sun week. */
export function weekStartOf(day: string): string {
  return addDays(day, 1 - isoWeekday(day));
}

/** Days the owner marked off (S-22): recent ones on day plans, older ones on closed plan days. */
export function daysOff({ dayPlans, planDays }: { dayPlans: Pick<DayPlan, 'planDate' | 'dayOff'>[]; planDays: Pick<PlanDay, 'day' | 'outcome'>[] }): Set<string> {
  const off = new Set<string>();
  for (const d of planDays) if (d.outcome === 'off') off.add(d.day);
  // A day plan is the owner's latest word on its day: un-marking a day off counts.
  for (const p of dayPlans) {
    if (p.dayOff) off.add(p.planDate);
    else off.delete(p.planDate);
  }
  return off;
}

// --- Schedules --------------------------------------------------------------------------------

/** The day a habit starts: its first schedule's. */
export function habitStart(habit: Pick<Habit, 'schedules'>): string | null {
  return habit.schedules[0]?.from ?? null;
}

/** The schedule in force on a day (null before the habit starts). */
export function scheduleOn(habit: Pick<Habit, 'schedules'>, day: string): HabitSchedule | null {
  let found: HabitSchedule | null = null;
  for (const entry of habit.schedules) {
    if (entry.from <= day) found = entry;
    else break;
  }
  return found;
}

/** Archived: its latest schedule is 'paused'. */
export function isArchived(habit: Pick<Habit, 'schedules'>): boolean {
  return habit.schedules[habit.schedules.length - 1]?.kind === 'paused';
}

/** Whether a day schedule asks for a check-in on a day (weekly and paused never do on their own). */
function scheduledOn(entry: HabitSchedule | null, day: string): boolean {
  if (!entry) return false;
  if (entry.kind === 'daily') return true;
  if (entry.kind === 'weekdays') return (entry.days ?? []).includes(isoWeekday(day));
  return false;
}

/** The schedule shape without its day: what the editor shows and sets. */
export type ScheduleShape = Omit<HabitSchedule, 'from'>;

const sameShape = (a: ScheduleShape, b: ScheduleShape) =>
  a.kind === b.kind &&
  (a.per_week ?? null) === (b.per_week ?? null) &&
  (a.target ?? null) === (b.target ?? null) &&
  JSON.stringify(a.days ?? []) === JSON.stringify(b.days ?? []) &&
  JSON.stringify(a.resume ?? null) === JSON.stringify(b.resume ?? null);

/** An entry's shape, without its day. */
export function shapeOf(entry: HabitSchedule): ScheduleShape {
  const { from: _from, ...shape } = entry;
  return shape;
}

/**
 * The schedule list after setting `next` from today: past entries stay; an entry for today (or a
 * later one) is replaced. Unchanged when `next` is already in force today.
 */
export function editSchedule(habit: Pick<Habit, 'schedules'>, next: ScheduleShape, today: string): HabitSchedule[] {
  const current = scheduleOn(habit, today);
  if (current && sameShape(shapeOf(current), next)) return habit.schedules;
  const kept = habit.schedules.filter((e) => e.from < today);
  // A habit that starts later than today (never made by the app) starts today instead.
  return normaliseSchedules([...kept, { ...next, from: today }]) ?? habit.schedules;
}

/** Pauses from today, remembering the schedule it paused (even one set today, whose entry this replaces). */
export function archiveSchedule(habit: Pick<Habit, 'schedules'>, today: string): HabitSchedule[] {
  const current = scheduleOn(habit, today);
  if (current?.kind === 'paused') return habit.schedules;
  const resume = current ? (shapeFrom(current) ?? undefined) : undefined;
  return editSchedule(habit, resume ? { kind: 'paused', resume } : { kind: 'paused' }, today);
}

/** The daily target in force on a day: its entry's (a paused one's resume), else the habit's own (sync.habit_target_on). */
export function targetOn(habit: Pick<Habit, 'schedules' | 'target'>, day: string): number {
  const entry = scheduleOn(habit, day);
  const own = entry?.kind === 'paused' ? entry.resume?.target : entry?.target;
  return own ?? habit.target;
}

/** A shape with the target in force today, for a schedule edit that doesn't set one. */
export function withTodayTarget(habit: Pick<Habit, 'schedules' | 'target'>, next: ScheduleShape, today: string): ScheduleShape {
  if (next.kind === 'paused' || next.target !== undefined) return next;
  return { ...next, target: targetOn(habit, today) };
}

/**
 * The schedule list after setting the daily target from today: the schedule in force today with
 * the new target (an archived habit's paused schedule keeps it for Unarchive). Unchanged when it
 * is already in force.
 */
export function retargetSchedule(habit: Pick<Habit, 'schedules' | 'target'>, target: number, today: string): HabitSchedule[] {
  const current = scheduleOn(habit, today);
  if (!current) return habit.schedules;
  const shape = shapeOf(current);
  if (shape.kind === 'paused') {
    if (!shape.resume) return habit.schedules;
    return editSchedule(habit, { ...shape, resume: { ...shape.resume, target } }, today);
  }
  return editSchedule(habit, { ...shape, target }, today);
}

/** Back to the schedule it paused, from today (else its last other schedule, else daily). */
export function unarchiveSchedule(habit: Pick<Habit, 'schedules'>, today: string): HabitSchedule[] {
  const latest = habit.schedules[habit.schedules.length - 1];
  const earlier = [...habit.schedules].reverse().find((e) => e.kind !== 'paused');
  const shape = latest?.kind === 'paused' && latest.resume ? latest.resume : earlier ? shapeFrom(earlier) : null;
  return editSchedule(habit, shape ?? { kind: 'daily' }, today);
}

// --- Check-ins --------------------------------------------------------------------------------

/** Check-ins by day for one habit. */
export function countsByDay(habitId: string, checkins: Pick<HabitCheckin, 'habitId' | 'day' | 'count'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of checkins) if (c.habitId === habitId) counts.set(c.day, c.count);
  return counts;
}

/** Whether a check-in can be made or changed on `day`: today or up to 7 days back, not before the habit starts. */
export function canCheckIn(habit: Pick<Habit, 'schedules' | 'deletedAt'>, day: string, today: string): boolean {
  const start = habitStart(habit);
  return !habit.deletedAt && start !== null && day >= start && day <= today && day >= addDays(today, -CHECKIN_DAYS_BACK);
}

/** The days a check-in can still be changed, oldest first (from the habit's start at the earliest). */
export function checkinWindow(habit: Pick<Habit, 'schedules' | 'deletedAt'>, today: string): string[] {
  const days: string[] = [];
  for (let i = CHECKIN_DAYS_BACK; i >= 0; i--) {
    const day = addDays(today, -i);
    if (canCheckIn(habit, day, today)) days.push(day);
  }
  return days;
}

// --- Streaks ----------------------------------------------------------------------------------

export type HabitOutcome = 'hit' | 'freeze' | 'miss' | 'skip';

/** One judged day (day habits) or week (weekly habits). */
export type HabitPeriod = { unit: 'day' | 'week'; start: string; outcome: HabitOutcome };

export type WeekProgress = { weekStart: string; done: number; quota: number };

export type HabitStreak = {
  streak: number;
  /** How the streak counts now: weeks when today's schedule is weekly. */
  unit: 'day' | 'week';
  freezes: number;
  hitsTowardFreeze: number;
  /** Judged periods, oldest first (today and this week only once hit). */
  history: HabitPeriod[];
};

type Ctx = { habit: Pick<Habit, 'id' | 'target' | 'schedules'>; counts: Map<string, number>; today: string; off: Set<string> };

const doneOn = (ctx: Ctx, day: string) => (ctx.counts.get(day) ?? 0) >= targetOn(ctx.habit, day);

/** The weekly entry judging the week starting `monday`, or null when it is not a weekly week. */
function weeklyEntryFor(ctx: Ctx, monday: string): HabitSchedule | null {
  const sunday = addDays(monday, 6);
  const entry = scheduleOn(ctx.habit, sunday < ctx.today ? sunday : ctx.today);
  return entry?.kind === 'weekly' ? entry : null;
}

function weekProgressOf(ctx: Ctx, monday: string, entry: HabitSchedule): WeekProgress {
  let done = 0;
  let offDays = 0;
  for (let i = 0; i < 7; i++) {
    const day = addDays(monday, i);
    if (day > ctx.today) break;
    if (doneOn(ctx, day)) done += 1;
  }
  for (let i = 0; i < 7; i++) if (ctx.off.has(addDays(monday, i))) offDays += 1;
  return { weekStart: monday, done, quota: Math.max(0, (entry.per_week ?? 1) - offDays) };
}

/** Every judged period up to today, oldest first. */
function periods(ctx: Ctx): HabitPeriod[] {
  const start = habitStart(ctx.habit);
  if (!start) return [];
  const out: HabitPeriod[] = [];
  const weekDone = new Set<string>();
  for (let day = start; day <= ctx.today; day = addDays(day, 1)) {
    const monday = weekStartOf(day);
    const weekly = weeklyEntryFor(ctx, monday);
    if (weekly) {
      // The week is judged once, at its first day the habit exists.
      if (weekDone.has(monday)) continue;
      weekDone.add(monday);
      const progress = weekProgressOf(ctx, monday, weekly);
      const finished = addDays(monday, 6) < ctx.today;
      let outcome: HabitOutcome | null;
      if (progress.quota > 0 && progress.done >= progress.quota) outcome = 'hit';
      else if (!finished) outcome = null;
      else if (progress.quota === 0 || weekly.from > monday) outcome = 'skip';
      else outcome = 'miss';
      if (outcome) out.push({ unit: 'week', start: monday, outcome });
      continue;
    }
    const entry = scheduleOn(ctx.habit, day);
    let outcome: HabitOutcome | null;
    if (doneOn(ctx, day)) outcome = 'hit';
    else if (day === ctx.today) outcome = null;
    else if (!scheduledOn(entry, day) || ctx.off.has(day)) outcome = 'skip';
    else outcome = 'miss';
    if (outcome) out.push({ unit: 'day', start: day, outcome });
  }
  return out;
}

/** A habit's streak, freezes and judged history as of today. */
export function habitStreak(
  habit: Pick<Habit, 'id' | 'target' | 'schedules'>,
  checkins: Pick<HabitCheckin, 'habitId' | 'day' | 'count'>[],
  today: string,
  off: Set<string>,
): HabitStreak {
  const ctx: Ctx = { habit, counts: countsByDay(habit.id, checkins), today, off };
  let streak = 0;
  let freezes = MAX_FREEZES;
  let hitsTowardFreeze = 0;
  const history: HabitPeriod[] = [];
  for (const period of periods(ctx)) {
    let outcome = period.outcome;
    if (outcome === 'miss' && freezes > 0) {
      outcome = 'freeze';
      freezes -= 1;
    }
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
    history.push({ ...period, outcome });
  }
  return { streak, unit: scheduleOn(habit, today)?.kind === 'weekly' ? 'week' : 'day', freezes, hitsTowardFreeze, history };
}

/** Where a habit stands today. */
export type TodayHabit =
  | { kind: 'day'; count: number; target: number; done: boolean; due: boolean }
  | { kind: 'week'; count: number; target: number; done: boolean; due: boolean; week: WeekProgress };

/**
 * Today's standing. `due`: it belongs on Today — a day habit scheduled today, or a weekly one
 * whose week is not yet met (or that was checked in today), never on a day off unless already
 * checked in; never when archived or deleted.
 */
export function todayHabit(
  habit: Pick<Habit, 'id' | 'target' | 'schedules' | 'deletedAt'>,
  checkins: Pick<HabitCheckin, 'habitId' | 'day' | 'count'>[],
  today: string,
  off: Set<string>,
): TodayHabit | null {
  const entry = scheduleOn(habit, today);
  if (!entry || habit.deletedAt) return null;
  const ctx: Ctx = { habit, counts: countsByDay(habit.id, checkins), today, off };
  const count = ctx.counts.get(today) ?? 0;
  const target = targetOn(habit, today);
  const done = count >= target;
  const live = entry.kind !== 'paused';
  if (entry.kind === 'weekly') {
    const week = weekProgressOf(ctx, weekStartOf(today), entry);
    const due = count > 0 || (!off.has(today) && week.done < week.quota);
    return { kind: 'week', count, target, done, due, week };
  }
  const due = live && (count > 0 || (!off.has(today) && scheduledOn(entry, today)));
  return { kind: 'day', count, target, done, due };
}

/** Active habits (not deleted or archived) in the owner's order, then by name. */
export function activeHabits<T extends Habit>(habits: T[]): T[] {
  return habits.filter((h) => !h.deletedAt && !isArchived(h)).sort(byOrder);
}

/** Archived habits (not deleted), by name. */
export function archivedHabits<T extends Habit>(habits: T[]): T[] {
  return habits.filter((h) => !h.deletedAt && isArchived(h)).sort((a, b) => a.name.localeCompare(b.name));
}

function byOrder(a: Habit, b: Habit): number {
  return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
}

/** "Daily", "Mon, Wed, Fri", "3× a week", "Paused". */
export function scheduleLabel(entry: ScheduleShape | null): string {
  if (!entry) return 'Not started';
  if (entry.kind === 'daily') return 'Daily';
  if (entry.kind === 'weekly') return `${entry.per_week ?? 1}× a week`;
  if (entry.kind === 'paused') return 'Paused';
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const days = entry.days ?? [];
  if (days.length === 7) return 'Daily';
  if (days.join() === '1,2,3,4,5') return 'Weekdays';
  return days.map((d) => names[d - 1]).join(', ');
}

/** "🔥 12" or "🔥 6 wk". */
export function streakLabel(streak: Pick<HabitStreak, 'streak' | 'unit'>): string {
  return streak.unit === 'week' ? `🔥 ${streak.streak} wk` : `🔥 ${streak.streak}`;
}

