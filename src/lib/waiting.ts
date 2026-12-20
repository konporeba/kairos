// Waiting-for follow-ups (S-11, FR-027): a task can wait for a person, with a follow-up date.
// Waiting tasks are someone else's work: the planners skip them (see `isWaiting`), and the
// server's roll-over and postponement count skip them too. The owner follows up from Today
// ("Again in 2 / 3 / 7 days", "Got it", "Back to me"); a missed follow-up stays late, visibly.
// The fields are the owner's alone (the AI never sets them). Rules match the server's
// sync.apply_task_change (migration 20261228090000).
import { addDays, daysBetween } from '@/lib/postponements';
import type { Task, TaskFields } from '@/lib/tasks';

/** The follow-up intervals offered (FR-027: "2 / 3 / 7 days"). */
export const FOLLOW_UP_DAYS = [2, 3, 7] as const;

/** Days ahead of the default follow-up when nothing sooner applies. */
export const DEFAULT_FOLLOW_UP_DAYS = 3;

/** An open, live task that waits on someone. */
export function isWaiting(task: Pick<Task, 'waitingFor' | 'completedAt' | 'deletedAt'>): boolean {
  return task.waitingFor !== null && !task.completedAt && !task.deletedAt;
}

/**
 * The follow-up when none is chosen: 3 days from today, or the due date when sooner, never
 * before today. Like the server's sync.default_follow_up.
 */
export function defaultFollowUp(today: string, dueDate: string | null): string {
  const inThree = addDays(today, DEFAULT_FOLLOW_UP_DAYS);
  if (dueDate === null) return inThree;
  const notPast = dueDate < today ? today : dueDate;
  return notPast < inThree ? notPast : inThree;
}

/** Days a follow-up is late (0 = due today); negative when it is still ahead. */
export function daysLate(task: Pick<Task, 'followUpOn'>, today: string): number {
  return task.followUpOn === null ? 0 : daysBetween(task.followUpOn, today);
}

export type DueFollowUp<T extends Task = Task> = { task: T; daysLate: number };

/** Follow-ups due today or late, the latest first (then by date and title). */
export function followUpsDue<T extends Task>(tasks: T[], today: string): DueFollowUp<T>[] {
  return tasks
    .filter((t) => isWaiting(t) && t.followUpOn !== null && t.followUpOn <= today)
    .map((task) => ({ task, daysLate: daysLate(task, today) }))
    .sort((a, b) => b.daysLate - a.daysLate || a.task.title.localeCompare(b.task.title) || a.task.id.localeCompare(b.task.id));
}

export type WaitingGroup<T extends Task = Task> = { person: string; tasks: T[]; late: number };

const key = (name: string) => name.toLocaleLowerCase();

/**
 * Open waiting tasks by person (names compared ignoring case; the earliest captured spelling
 * names the group). Each group's tasks by follow-up date; groups by their earliest follow-up,
 * so late ones come first. `late` counts the group's follow-ups due today or earlier.
 */
export function waitingGroups<T extends Task>(tasks: T[], today: string): WaitingGroup<T>[] {
  const groups = new Map<string, WaitingGroup<T>>();
  const waiting = tasks.filter(isWaiting).sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
  for (const task of waiting) {
    const name = task.waitingFor as string;
    const group = groups.get(key(name)) ?? { person: name, tasks: [], late: 0 };
    group.tasks.push(task);
    if (task.followUpOn !== null && task.followUpOn <= today) group.late += 1;
    groups.set(key(name), group);
  }
  const first = (g: WaitingGroup<T>) => g.tasks[0].followUpOn ?? '9999-12-31';
  for (const g of groups.values()) {
    g.tasks.sort(
      (a, b) => (a.followUpOn ?? '9999-12-31').localeCompare(b.followUpOn ?? '9999-12-31') || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
    );
  }
  return [...groups.values()].sort((a, b) => first(a).localeCompare(first(b)) || key(a.person).localeCompare(key(b.person)));
}

/**
 * People the owner has waited on (any task the device holds), each once ignoring case (the
 * most recently captured spelling), starting with `typed` when given; the most recent first.
 */
export function knownPeople(tasks: Task[], typed = ''): string[] {
  const prefix = key(typed.trim());
  const seen = new Set<string>();
  const out: string[] = [];
  const recentFirst = tasks
    .filter((t) => t.waitingFor !== null && !t.deletedAt)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.id.localeCompare(b.id));
  for (const task of recentFirst) {
    const name = task.waitingFor as string;
    if (seen.has(key(name)) || !key(name).startsWith(prefix)) continue;
    seen.add(key(name));
    out.push(name);
  }
  return out;
}

/** Start waiting for `person`: the follow-up chosen, or the default. */
export function waitingFields(person: string, today: string, dueDate: string | null, followUpOn?: string): TaskFields {
  return { waiting_for: person, follow_up_on: followUpOn ?? defaultFollowUp(today, dueDate) };
}

/**
 * What a follow-up action writes. "Got it" completes the task (the engine's complete path).
 * "Back to me" also moves a past due date to today: the roll-over skipped the task while it
 * waited, and the waiting time is not the owner's postponement (the server agrees).
 */
export type FollowUpAction = { kind: 'again'; days: number } | { kind: 'again'; on: string } | { kind: 'back' };

export function followUpFields(task: Pick<Task, 'followUpCount' | 'dueDate'>, action: FollowUpAction, today: string): TaskFields {
  if (action.kind === 'back') return task.dueDate != null && task.dueDate < today ? { waiting_for: null, due_date: today } : { waiting_for: null };
  const next = 'days' in action ? addDays(today, action.days) : action.on;
  return { follow_up_on: next, follow_up_count: task.followUpCount + 1, followed_up_on: today };
}

/**
 * "follow up today", "follow up Tue 23 Dec" (via `day`), or "3 days late"; for the badge and
 * the Follow up section.
 */
export function followUpLabel(task: Pick<Task, 'followUpOn'>, today: string, day: (date: string) => string): string {
  if (task.followUpOn === null) return '';
  const late = daysLate(task, today);
  if (late > 0) return `${late} ${late === 1 ? 'day' : 'days'} late`;
  return late === 0 ? 'follow up today' : `follow up ${day(task.followUpOn)}`;
}
