// Postponements on the device (S-06): each slip of a task's due date to a later day, by the
// nightly roll-over ('auto') or by the owner ('owner'). Rows are written only by the server
// (trigger and roll-over job); the device reads them and derives counts with pure selectors.
// "Move to…" on the day of a roll-over replaces it (rescheduledAt set, toDate the chosen date),
// so it stays one postponement.
import { dayLabel } from '@/lib/calendar-import';
import { parseCapture } from '@/lib/capture-parser';
import type { EntityDef, ServerRow } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

export type PostponementKind = 'owner' | 'auto';

export type Postponement = {
  id: string;
  taskId: string;
  /** "YYYY-MM-DD" */
  fromDate: string;
  /** "YYYY-MM-DD", always after fromDate. */
  toDate: string;
  kind: PostponementKind;
  /** Server-written, e.g. "Moved from Mon 15 Dec — not done" (roll-overs only). */
  reason: string | null;
  aiChangeId: string | null;
  /** When the owner chose another date for this roll-over on its day (Move to…). */
  rescheduledAt: string | null;
  createdAt: string;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, never>;
};

type PostponementRow = {
  id: string;
  task_id: string;
  from_date: string;
  to_date: string;
  kind: PostponementKind;
  reason: string | null;
  ai_change_id: string | null;
  rescheduled_at: string | null;
  created_at: string;
};

/** Postponed this many times or more: chronic (FR-028), and later the stuck-task prompt (S-21). */
export const CHRONIC_AT = 3;

export const postponementEntity: EntityDef<Postponement> = {
  name: 'postponement',
  table: 'postponements',
  columns: 'id, task_id, from_date, to_date, kind, reason, ai_change_id, rescheduled_at, created_at, updated_at',
  fromRow(raw: ServerRow) {
    const row = raw as PostponementRow;
    return {
      id: row.id,
      taskId: row.task_id,
      fromDate: row.from_date,
      toDate: row.to_date,
      kind: row.kind,
      reason: row.reason ?? null,
      aiChangeId: row.ai_change_id ?? null,
      rescheduledAt: row.rescheduled_at ?? null,
      createdAt: row.created_at,
      fieldEditedAt: {},
      fieldSource: {},
    };
  },
  // Only the server writes postponements.
  fieldToKey: {},
  create: () => null,
  normalise: (row) => row,
  // A few rows per task a year: keep them all, so counts are complete.
  keep: () => true,
  fullFetchFilters: () => [],
};

const DAY_MS = 86_400_000;

/** Whole days from one "YYYY-MM-DD" to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

// Each list's postponements grouped by task, oldest first, worked out once per list: the badge,
// the reason line and the history read it for every row on every render.
const byTaskCache = new WeakMap<readonly Postponement[], Map<string, Postponement[]>>();
const NONE: readonly Postponement[] = [];

function byTask(postponements: readonly Postponement[]): Map<string, Postponement[]> {
  let index = byTaskCache.get(postponements);
  if (!index) {
    index = new Map();
    for (const p of postponements) {
      const own = index.get(p.taskId);
      if (own) own.push(p);
      else index.set(p.taskId, [p]);
    }
    for (const own of index.values()) {
      own.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
    }
    byTaskCache.set(postponements, index);
  }
  return index;
}

/** A task's postponements, oldest first (shared: never mutate). */
function ofTask(taskId: string, postponements: readonly Postponement[]): readonly Postponement[] {
  return byTask(postponements).get(taskId) ?? NONE;
}

export type PostponeStats = { count: number; days: number; chronic: boolean };

/** How often a task was postponed, the days it slipped in total, and whether that is chronic. */
export function postponeStats(taskId: string, postponements: readonly Postponement[]): PostponeStats {
  const own = ofTask(taskId, postponements);
  const days = own.reduce((sum, p) => sum + daysBetween(p.fromDate, p.toDate), 0);
  return { count: own.length, days, chronic: own.length >= CHRONIC_AT };
}

/** 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st … */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** The newest postponement, when it is a roll-over to `today` the owner has not moved (Move to… offered). */
function todaysRollover(taskId: string, today: string, postponements: readonly Postponement[]): Postponement | null {
  const own = ofTask(taskId, postponements);
  const last = own[own.length - 1];
  return last && last.kind === 'auto' && last.toDate === today && !last.rescheduledAt ? last : null;
}

/**
 * The line under a task the roll-over moved to today, e.g. "Moved from Mon 15 Dec — not done ·
 * 3rd postponement, 5 days late"; null when it was not rolled over today (or was moved since).
 */
export function rolloverReason(taskId: string, today: string, postponements: readonly Postponement[]): string | null {
  const rollover = todaysRollover(taskId, today, postponements);
  if (!rollover) return null;
  const { count, days } = postponeStats(taskId, postponements);
  const head = rollover.reason ?? `Moved from ${dayLabel(rollover.fromDate)} — not done`;
  return `${head} · ${ordinal(count)} postponement, ${days} day${days === 1 ? '' : 's'} late`;
}

/** Whether "Move to…" is offered: the task was rolled over today and still sits on that date. */
export function canMoveRollover(taskId: string, today: string, postponements: readonly Postponement[]): boolean {
  return todaysRollover(taskId, today, postponements) !== null;
}

export type HistoryEntry = {
  id: string;
  /** "rolled over", "rolled over, then you chose Fri 25 Dec" or "by you". */
  by: string;
  fromDate: string;
  toDate: string;
  days: number;
  createdAt: string;
};

/** A task's postponements for its history list, newest first. */
export function historyOf(taskId: string, postponements: readonly Postponement[]): HistoryEntry[] {
  return [...ofTask(taskId, postponements)]
    .reverse()
    .map((p) => ({
      id: p.id,
      by: p.kind === 'owner' ? 'by you' : p.rescheduledAt ? `rolled over, then you chose ${dayLabel(p.toDate)}` : 'rolled over',
      fromDate: p.fromDate,
      toDate: p.toDate,
      days: daysBetween(p.fromDate, p.toDate),
      createdAt: p.createdAt,
    }));
}

/** "YYYY-MM-DD" plus n days. */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Move to…'s quick choices: tomorrow, and the next Monday after today (a week on when today is Monday). */
export function moveToChoices(today: string): { tomorrow: string; nextMonday: string } {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return { tomorrow: addDays(today, 1), nextMonday: addDays(today, ((8 - weekday) % 7) || 7) };
}

/**
 * The date a typed phrase ("fri", "20 dec", "in 3 days") means for Move to…, or why it can't be
 * used: Move to… only goes forward, from tomorrow on.
 */
export function moveToDate(phrase: string, now: Date, today: string): { date: string } | { problem: string } {
  const date = phrase.trim() ? parseCapture(phrase, now, ['time', 'priority']).dueDate : null;
  if (!date) return { problem: "Couldn't understand that date — try fri, 20 dec or in 3 days." };
  if (date <= today) return { problem: 'Pick a day from tomorrow on.' };
  return { date };
}

// Per-task stats for every row on screen, worked out once per postponement list.
const statsCache = new WeakMap<readonly Postponement[], Map<string, PostponeStats>>();

/** postponeStats for every task, cached per list (rows read it once each render). */
export function statsByTask(postponements: readonly Postponement[]): Map<string, PostponeStats> {
  let index = statsCache.get(postponements);
  if (!index) {
    index = new Map();
    for (const id of byTask(postponements).keys()) index.set(id, postponeStats(id, postponements));
    statsCache.set(postponements, index);
  }
  return index;
}

type StuckTask = Pick<Task, 'id' | 'completedAt' | 'deletedAt' | 'waitingFor' | 'stuckDecidedAt'>;

/**
 * Whether the owner should decide on this task (S-21, FR-029): open, not waiting, postponed
 * CHRONIC_AT times or more, and postponed again since the owner last decided (or never decided).
 * The server moves a decision past the postponement its own save records (book a slot), so the
 * prompt returns only on a later slip.
 */
export function isStuck(task: StuckTask, postponements: readonly Postponement[]): boolean {
  if (task.completedAt || task.deletedAt || task.waitingFor) return false;
  const own = ofTask(task.id, postponements);
  if (own.length < CHRONIC_AT) return false;
  if (!task.stuckDecidedAt) return true;
  return Date.parse(own[own.length - 1].createdAt) > Date.parse(task.stuckDecidedAt);
}

const stuckCache = new WeakMap<readonly Postponement[], WeakMap<readonly StuckTask[], Set<string>>>();

/** Ids of the stuck tasks among `tasks`, worked out once per pair of lists (rows look them up). */
export function stuckTaskIds(tasks: readonly StuckTask[], postponements: readonly Postponement[]): Set<string> {
  let byTasks = stuckCache.get(postponements);
  if (!byTasks) {
    byTasks = new WeakMap();
    stuckCache.set(postponements, byTasks);
  }
  let ids = byTasks.get(tasks);
  if (!ids) {
    const index = byTask(postponements);
    ids = new Set();
    for (const task of tasks) {
      if ((index.get(task.id)?.length ?? 0) >= CHRONIC_AT && isStuck(task, postponements)) ids.add(task.id);
    }
    byTasks.set(tasks, ids);
  }
  return ids;
}
