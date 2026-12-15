// Client task model, the task entity for the sync engine, and pure selectors. The screens
// render the server rows with the device's pending changes (the outbox) applied on top, so
// offline and online look the same. No storage or network here: everything is unit-testable.
// Dates are device-local.
import type { Priority } from '@/lib/capture-parser';
import { type Change, type EntityDef, overlay, type Pending, type ServerRow, type Source } from '@/lib/sync-model';

export type Task = {
  id: string;
  title: string;
  rawInput: string;
  /** YYYY-MM-DD, a calendar date with no time zone. */
  dueDate: string | null;
  /** HH:mm, only with a dueDate. */
  dueTime: string | null;
  priority: Priority;
  completedAt: string | null;
  deletedAt: string | null;
  /** Device time of capture (ISO). */
  capturedAt: string;
  /** Per field (server field names), the time of the edit that set it (ISO). */
  fieldEditedAt: Record<string, string>;
  /** Per field (server field names), who set it. */
  fieldSource: Record<string, Source>;
};

export type PendingTask = Pending<Task>;

/** Task field names as the server's apply_changes accepts them. */
export type TaskFields = Partial<{
  title: string;
  raw_input: string;
  due_date: string | null;
  due_time: string | null;
  priority: Priority;
  completed_at: string | null;
  deleted_at: string | null;
  captured_at: string;
}>;

export type TaskRow = {
  id: string;
  title: string;
  raw_input: string;
  due_date: string | null;
  due_time: string | null;
  priority: number;
  completed_at: string | null;
  deleted_at: string | null;
  captured_at: string;
  field_edited_at: Record<string, string> | null;
  field_source?: Record<string, Source> | null;
};

export function taskFromRow(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    rawInput: row.raw_input,
    dueDate: row.due_date,
    dueTime: row.due_time ? row.due_time.slice(0, 5) : null, // Postgres sends HH:mm:ss
    priority: clampPriority(row.priority),
    completedAt: row.completed_at,
    deletedAt: row.deleted_at,
    capturedAt: row.captured_at,
    fieldEditedAt: row.field_edited_at ?? {},
    fieldSource: row.field_source ?? {},
  };
}

function clampPriority(n: number): Priority {
  return (n >= 0 && n <= 3 ? n : 0) as Priority;
}

const FIELD_TO_KEY = {
  title: 'title',
  raw_input: 'rawInput',
  due_date: 'dueDate',
  due_time: 'dueTime',
  priority: 'priority',
  completed_at: 'completedAt',
  deleted_at: 'deletedAt',
  captured_at: 'capturedAt',
} as const satisfies Record<keyof TaskFields, keyof Task>;

const COMPLETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** Tasks as the sync engine sees them. Rules here match the server's sync.apply_task_change. */
export const taskEntity: EntityDef<Task> = {
  name: 'task',
  table: 'tasks',
  columns:
    'id, title, raw_input, due_date, due_time, priority, completed_at, deleted_at, captured_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => taskFromRow(row as TaskRow),
  fieldToKey: FIELD_TO_KEY,
  create(id, fields) {
    const f = fields as TaskFields;
    if (f.title === undefined || f.raw_input === undefined || f.captured_at === undefined) return null;
    return {
      id,
      title: f.title,
      rawInput: f.raw_input,
      dueDate: f.due_date ?? null,
      dueTime: f.due_time ?? null,
      priority: f.priority ?? 0,
      completedAt: f.completed_at ?? null,
      deletedAt: f.deleted_at ?? null,
      capturedAt: f.captured_at,
    };
  },
  // Like the server: a time only exists with a date.
  normalise: (task) => (task.dueDate === null && task.dueTime !== null ? { ...task, dueTime: null } : task),
  // Open tasks, plus those completed or deleted in the last 7 days (so an Undo still finds them).
  keep(task, now) {
    const recent = (iso: string | null) => iso === null || now.getTime() - Date.parse(iso) <= COMPLETED_KEPT_MS;
    return recent(task.completedAt) && recent(task.deletedAt);
  },
  fullFetchFilters(now) {
    const since = new Date(now.getTime() - COMPLETED_KEPT_MS).toISOString();
    return [`deleted_at.is.null,deleted_at.gte.${since}`, `completed_at.is.null,completed_at.gte.${since}`];
  },
};

/** Tasks with the queued changes applied (see `overlay`). */
export function applyChanges(tasks: Task[], outbox: Change[]): PendingTask[] {
  return overlay(taskEntity, tasks, outbox);
}

/** YYYY-MM-DD of a moment in the device's time zone. */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function dayOf(iso: string | null): string | null {
  return iso ? localDay(new Date(iso)) : null;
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

function cmpTime(a: string, b: string): number {
  return Date.parse(a) - Date.parse(b);
}

/**
 * Today: due today or overdue, plus undated tasks captured today; open ones and those
 * completed today. Overdue first, then timed before untimed, then priority, then capture
 * order; completed-today last.
 */
export function todayTasks<T extends Task>(tasks: T[], now: Date): T[] {
  const today = localDay(now);
  const picked = tasks.filter((t) => {
    if (t.deletedAt) return false;
    if (t.completedAt && dayOf(t.completedAt) !== today) return false;
    return t.dueDate !== null ? t.dueDate <= today : dayOf(t.capturedAt) === today;
  });
  return picked.sort(
    (a, b) =>
      Number(a.completedAt !== null) - Number(b.completedAt !== null) ||
      cmp(a.dueDate ?? today, b.dueDate ?? today) ||
      cmpNullsLast(a.dueTime, b.dueTime) ||
      b.priority - a.priority ||
      cmpTime(a.capturedAt, b.capturedAt) ||
      cmp(a.id, b.id),
  );
}

/**
 * List: every open task by due date (undated last), then priority, then newest capture;
 * and, separately, tasks completed in the last 7 days, most recent first.
 */
export function listTasks<T extends Task>(tasks: T[], now: Date): { open: T[]; completed: T[] } {
  const live = tasks.filter((t) => !t.deletedAt);
  const open = live
    .filter((t) => !t.completedAt)
    .sort(
      (a, b) =>
        cmpNullsLast(a.dueDate, b.dueDate) ||
        b.priority - a.priority ||
        cmpTime(b.capturedAt, a.capturedAt) ||
        cmp(a.id, b.id),
    );
  const completed = live
    .filter((t) => t.completedAt && now.getTime() - Date.parse(t.completedAt) <= COMPLETED_KEPT_MS)
    .sort((a, b) => cmpTime(b.completedAt as string, a.completedAt as string) || cmp(a.id, b.id));
  return { open, completed };
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today 15:00", "Tomorrow", "Fri 19 Dec", "Tue 5 Jan 2027"; overdue when an open task's date is past. */
export function formatDue(task: Task, now: Date): { label: string; overdue: boolean } | null {
  if (!task.dueDate) return null;
  const [y, m, d] = task.dueDate.split('-').map(Number);
  const due = new Date(y, m - 1, d);
  const today = localDay(now);
  const shift = (days: number) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  let label: string;
  if (task.dueDate === today) label = 'Today';
  else if (task.dueDate === shift(1)) label = 'Tomorrow';
  else if (task.dueDate === shift(-1)) label = 'Yesterday';
  else {
    label = `${DAY_SHORT[due.getDay()]} ${d} ${MONTH_SHORT[m - 1]}`;
    if (y !== now.getFullYear()) label += ` ${y}`;
  }
  if (task.dueTime) label += ` ${task.dueTime}`;
  return { label, overdue: !task.completedAt && task.dueDate < today };
}
