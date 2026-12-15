// Client task model and pure selectors. The screens render the server snapshot with the
// device's pending changes (the outbox) applied on top, so offline and online look the same.
// No storage or network here: everything is unit-testable. Dates are device-local.
import type { Priority } from '@/lib/capture-parser';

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
};

export type PendingTask = Task & { pending: boolean };

/** Field names as the server's apply_task_changes accepts them. */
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

/** One queued change; mirrors the RPC change shape. `id` identifies the change itself. */
export type TaskChange = {
  id: string;
  task_id: string;
  edited_at: string;
  fields: TaskFields;
};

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

/**
 * Snapshot with the outbox applied in order, by the server's rule: a field is written only
 * when the change is later than that field's last edit. A change for a task not in the
 * snapshot creates it when it carries what an insert needs. Every task with a queued
 * change is `pending`.
 */
export function applyChanges(snapshot: Task[], outbox: TaskChange[]): PendingTask[] {
  const byId = new Map<string, PendingTask>(snapshot.map((t) => [t.id, { ...t, pending: false }]));

  for (const change of outbox) {
    const editedAt = Date.parse(change.edited_at);
    const existing = byId.get(change.task_id);
    const { fields } = change;

    if (!existing) {
      if (fields.title === undefined || fields.raw_input === undefined || fields.captured_at === undefined) continue;
      const created: PendingTask = {
        id: change.task_id,
        title: fields.title,
        rawInput: fields.raw_input,
        dueDate: fields.due_date ?? null,
        dueTime: fields.due_date ? (fields.due_time ?? null) : null,
        priority: fields.priority ?? 0,
        completedAt: fields.completed_at ?? null,
        deletedAt: fields.deleted_at ?? null,
        capturedAt: fields.captured_at,
        fieldEditedAt: Object.fromEntries(Object.keys(fields).map((k) => [k, change.edited_at])),
        pending: true,
      };
      byId.set(change.task_id, created);
      continue;
    }

    const next: PendingTask = { ...existing, fieldEditedAt: { ...existing.fieldEditedAt }, pending: true };
    for (const field of Object.keys(fields) as (keyof TaskFields)[]) {
      const stamp = next.fieldEditedAt[field];
      if (stamp !== undefined && !(editedAt > Date.parse(stamp))) continue;
      (next as Record<string, unknown>)[FIELD_TO_KEY[field]] = fields[field] ?? null;
      next.fieldEditedAt[field] = change.edited_at;
    }
    if (next.dueDate === null) next.dueTime = null; // like the server: a time only exists with a date
    byId.set(change.task_id, next);
  }

  return [...byId.values()];
}

/** YYYY-MM-DD of a moment in the device's time zone. */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function dayOf(iso: string | null): string | null {
  return iso ? localDay(new Date(iso)) : null;
}

const COMPLETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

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
