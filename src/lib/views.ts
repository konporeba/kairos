// Selectors for the Views tab (S-08): which tasks the matrix (and later the board) shows, how
// they group, and what a move writes. Pure and device-local, like the other selectors.
import { liveListId, liveListIds, type List } from '@/lib/lists';
import { type Quadrant, quadrantOf } from '@/lib/priority';
import { liveParent, localDay, type Task } from '@/lib/tasks';

/** The shared list filter: every list, the Inbox, or one list's id. */
export type ListFilter = 'all' | 'inbox' | (string & {});

export type Card<T extends Task = Task> = {
  task: T;
  /** Subtasks that are not deleted, and how many of them are done. */
  subtasks: { done: number; total: number };
};

/** Non-deleted parent tasks the filter keeps (a subtask whose parent is gone counts as a parent), with subtask counts. */
function parentCards<T extends Task>(tasks: T[], lists: List[], filter: ListFilter, keep: (t: T) => boolean): Card<T>[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const counts = new Map<string, { done: number; total: number }>();
  const parents: T[] = [];
  for (const t of tasks) {
    if (t.deletedAt) continue;
    const parent = t.parentId != null && t.parentId !== t.id ? liveParent(t, byId) : null;
    if (parent) {
      const c = counts.get(parent.id) ?? { done: 0, total: 0 };
      c.total += 1;
      if (t.completedAt) c.done += 1;
      counts.set(parent.id, c);
    } else if (keep(t)) {
      parents.push(t);
    }
  }
  const live = filter === 'all' ? null : liveListIds(lists);
  const wanted = filter === 'inbox' ? null : filter;
  return parents
    .filter((t) => live === null || liveListId(t, live) === wanted)
    .map((task) => ({ task, subtasks: counts.get(task.id) ?? { done: 0, total: 0 } }));
}

/**
 * Open, non-deleted parent tasks (a subtask whose parent is gone shows as a card itself), each
 * with its subtask counts, kept to the filtered list (unknown or deleted lists count as Inbox).
 */
export function openCards<T extends Task>(tasks: T[], lists: List[], filter: ListFilter): Card<T>[] {
  return parentCards(tasks, lists, filter, (t) => !t.completedAt);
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

/**
 * Cards per quadrant (the same quadrant as the row badges), each ordered like Today: by due
 * date (overdue first, undated last), timed before untimed, then capture order.
 */
export function byQuadrant<T extends Task>(cards: Card<T>[], now: Date): Record<Quadrant, Card<T>[]> {
  const groups: Record<Quadrant, Card<T>[]> = { 1: [], 2: [], 3: [], 4: [] };
  for (const card of cards) groups[quadrantOf(card.task, now).quadrant].push(card);
  const order = (a: Card<T>, b: Card<T>) =>
    cmpNullsLast(a.task.dueDate, b.task.dueDate) ||
    cmpNullsLast(a.task.dueTime ?? a.task.startTime, b.task.dueTime ?? b.task.startTime) ||
    Date.parse(a.task.capturedAt) - Date.parse(b.task.capturedAt) ||
    cmp(a.task.id, b.task.id);
  for (const q of [1, 2, 3, 4] as const) groups[q].sort(order);
  return groups;
}

/**
 * What moving a task to a quadrant writes: both marks explicitly (false, not null), so a task
 * due soon moved to Q2 or Q4 is no longer urgent by its date.
 */
export function quadrantFields(q: Quadrant): { important: boolean; urgent: boolean } {
  return { important: q === 1 || q === 2, urgent: q === 1 || q === 3 };
}

/** Days the board's Done column reaches back, counting today. */
export const DONE_DAYS = 7;

export type BoardColumns<T extends Task> = { todo: Card<T>[]; doing: Card<T>[]; done: Card<T>[] };

/**
 * The board: open cards by their status, each column by quadrant then like the matrix; Done =
 * parent tasks completed today or in the 6 days before (device days), most recent first.
 */
export function boardColumns<T extends Task>(tasks: T[], lists: List[], filter: ListFilter, now: Date): BoardColumns<T> {
  const since = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (DONE_DAYS - 1)));
  const open = byQuadrant(openCards(tasks, lists, filter), now);
  const ordered = [...open[1], ...open[2], ...open[3], ...open[4]];
  const done = parentCards(tasks, lists, filter, (t) => t.completedAt !== null && localDay(new Date(t.completedAt)) >= since).sort(
    (a, b) => Date.parse(b.task.completedAt as string) - Date.parse(a.task.completedAt as string) || cmp(a.task.id, b.task.id),
  );
  return {
    todo: ordered.filter((c) => c.task.boardStatus !== 'doing'),
    doing: ordered.filter((c) => c.task.boardStatus === 'doing'),
    done,
  };
}

/**
 * The matrix's day filter: every task, those for today (overdue ones too, as TickTick shows
 * them), tomorrow, the next 7 days (with overdue), undated ones, or one day (`YYYY-MM-DD`).
 */
export type DayFilter = 'all' | 'today' | 'tomorrow' | 'week' | 'none' | (string & {});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a day filter is one this app reads (a known key or a calendar day). */
export function isDayFilter(value: unknown): value is DayFilter {
  return typeof value === 'string' && (['all', 'today', 'tomorrow', 'week', 'none'].includes(value) || DAY.test(value));
}

function plusDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d + n));
  return at.toISOString().slice(0, 10);
}

/**
 * Whether a task falls on the filter's days. A task's days run from its start (or due) date to
 * its due (or start) date, so a task over several days counts on each of them; one is overdue
 * when its last day is before today.
 */
export function onDays(task: Pick<Task, 'startDate' | 'dueDate'>, filter: DayFilter, today: string): boolean {
  if (filter === 'all') return true;
  const first = task.startDate ?? task.dueDate;
  const last = task.dueDate ?? task.startDate;
  if (filter === 'none') return first === null;
  if (first === null || last === null) return false;
  const span = (from: string, to: string) => first <= to && last >= from;
  if (filter === 'today') return first <= today;
  if (filter === 'week') return first <= plusDays(today, 6);
  if (filter === 'tomorrow') return span(plusDays(today, 1), plusDays(today, 1));
  return span(filter, filter);
}
