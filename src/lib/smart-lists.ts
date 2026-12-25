// The Tasks tab's lists, TickTick-style: smart lists (Today, Tomorrow, Next 7 days, Inbox, All,
// Waiting for, Completed, Trash), the owner's lists and tags, and how a list's tasks are grouped
// on screen (by date, priority, list, or not at all) and sorted, with subtasks under their parent.
// Pure: no storage or network. Dates are device-local, like the rest of the task model.
import { type List, liveListId, liveListIds, tasksInList } from '@/lib/lists';
import { displayName } from '@/lib/list-icons';
import { type Quadrant, QUADRANT_LABEL, quadrantOf } from '@/lib/priority';
import { type Tag, tasksWithTag } from '@/lib/tags';
import { listTasks, localDay, type Task, todayTasks } from '@/lib/tasks';
import { isWaiting, waitingGroups } from '@/lib/waiting';

export type SmartList = 'today' | 'tomorrow' | 'week' | 'inbox' | 'all' | 'waiting' | 'completed' | 'trash';

export const SMART_LISTS: readonly SmartList[] = ['today', 'tomorrow', 'week', 'inbox', 'all', 'waiting', 'completed', 'trash'];

export const SMART_LABEL: Record<SmartList, string> = {
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'Next 7 days',
  inbox: 'Inbox',
  all: 'All',
  waiting: 'Waiting for',
  completed: 'Completed',
  trash: 'Trash',
};

export type ListRef = { kind: 'smart'; key: SmartList } | { kind: 'list'; id: string } | { kind: 'tag'; id: string };

export const TODAY: ListRef = { kind: 'smart', key: 'today' };

/** The `?list=` value of a list: "today", "list:<id>", "tag:<id>". */
export function refParam(ref: ListRef): string {
  return ref.kind === 'smart' ? ref.key : `${ref.kind}:${ref.id}`;
}

export function sameRef(a: ListRef, b: ListRef): boolean {
  return refParam(a) === refParam(b);
}

/** The list a `?list=` names. An unknown or deleted list or tag falls back to Today. */
export function parseRef(param: string | null | undefined, lists: Pick<List, 'id' | 'deletedAt'>[], tags: Pick<Tag, 'id' | 'deletedAt'>[]): ListRef {
  if (!param) return TODAY;
  if ((SMART_LISTS as readonly string[]).includes(param)) return { kind: 'smart', key: param as SmartList };
  const [kind, id] = [param.slice(0, param.indexOf(':')), param.slice(param.indexOf(':') + 1)];
  if (kind === 'list' && lists.some((l) => l.id === id && l.deletedAt === null)) return { kind: 'list', id };
  if (kind === 'tag' && tags.some((t) => t.id === id && t.deletedAt === null)) return { kind: 'tag', id };
  return TODAY;
}

/** "Today", "Clients", "#client". */
export function refTitle(ref: ListRef, lists: Pick<List, 'id' | 'name'>[], tags: Pick<Tag, 'id' | 'name'>[]): string {
  if (ref.kind === 'smart') return SMART_LABEL[ref.key];
  if (ref.kind === 'list') return displayName(lists.find((l) => l.id === ref.id)?.name ?? 'List');
  return displayName(tags.find((t) => t.id === ref.id)?.name ?? 'Tag');
}

/** Where a task captured while this list is open goes: its list, its tag; Inbox otherwise. */
export function captureTarget(ref: ListRef): { listId: string | null; tagIds: string[]; dueTomorrow: boolean } {
  return {
    listId: ref.kind === 'list' ? ref.id : null,
    tagIds: ref.kind === 'tag' ? [ref.id] : [],
    // Like TickTick: a task added to Tomorrow is due tomorrow unless the text says otherwise.
    dueTomorrow: ref.kind === 'smart' && ref.key === 'tomorrow',
  };
}

function shift(now: Date, days: number): string {
  return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
}

const live = <T extends Task>(tasks: T[]) => tasks.filter((t) => !t.deletedAt);
// A waiting task is someone else's work (S-11): it shows under Waiting for, not in the dated lists.
const ownOpen = <T extends Task>(tasks: T[]) => live(tasks).filter((t) => !t.completedAt && t.waitingFor === null);
const doneToday = <T extends Task>(tasks: T[], now: Date) =>
  live(tasks)
    .filter((t) => t.completedAt !== null && localDay(new Date(t.completedAt)) === localDay(now))
    .sort((a, b) => Date.parse(b.completedAt as string) - Date.parse(a.completedAt as string));

/** A list's open tasks and the completed ones shown under them. */
export function tasksFor<T extends Task>(ref: ListRef, tasks: T[], lists: List[], now: Date): { open: T[]; done: T[] } {
  if (ref.kind === 'list') {
    const { open, completed } = tasksInList(tasks, lists, ref.id, now);
    return { open, done: completed };
  }
  if (ref.kind === 'tag') {
    const { open, completed } = tasksWithTag(tasks, ref.id, now);
    return { open, done: completed };
  }
  switch (ref.key) {
    case 'today': {
      const picked = todayTasks(tasks, now);
      return { open: picked.filter((t) => !t.completedAt), done: picked.filter((t) => t.completedAt) };
    }
    case 'tomorrow': {
      const day = shift(now, 1);
      return { open: ownOpen(tasks).filter((t) => t.dueDate === day || (t.dueDate === null && t.startDate === day)), done: [] };
    }
    case 'week': {
      const end = shift(now, 6);
      const open = ownOpen(tasks).filter((t) => (t.dueDate !== null && t.dueDate <= end) || (t.startDate !== null && t.startDate <= end));
      return { open, done: doneToday(tasks, now) };
    }
    case 'inbox': {
      const { open, completed } = tasksInList(tasks, lists, null, now);
      return { open, done: completed };
    }
    case 'all': {
      const { open, completed } = listTasks(tasks, now);
      return { open, done: completed };
    }
    case 'waiting': {
      const open = live(tasks)
        .filter(isWaiting)
        .sort((a, b) => (a.followUpOn ?? '9999').localeCompare(b.followUpOn ?? '9999') || a.id.localeCompare(b.id));
      return { open, done: [] };
    }
    case 'completed':
      return { open: [], done: listTasks(tasks, now).completed };
    case 'trash':
      return { open: [], done: [] };
  }
}

/** How long a deleted task shows in Trash. */
export const TRASH_DAYS = 30;

/**
 * Trash (TickTick's): tasks deleted in the last 30 days, newest first, each with the subtasks
 * deleted with it (within a minute of it), so Restore brings them back together. A subtask
 * deleted on its own shows by itself.
 */
export function trashOf<T extends Task>(tasks: T[], now: Date): { task: T; subtaskIds: string[] }[] {
  const since = now.getTime() - TRASH_DAYS * 86_400_000;
  const deleted = tasks.filter((t) => t.deletedAt && Date.parse(t.deletedAt) >= since);
  const at = new Map(deleted.map((t) => [t.id, Date.parse(t.deletedAt as string)]));
  const withParent = (c: T) => c.parentId !== null && at.has(c.parentId) && Math.abs((at.get(c.parentId) as number) - (at.get(c.id) as number)) <= 60_000;
  return deleted
    .filter((t) => !withParent(t))
    .sort((a, b) => (at.get(b.id) as number) - (at.get(a.id) as number) || a.id.localeCompare(b.id))
    .map((task) => ({ task, subtaskIds: deleted.filter((c) => c.parentId === task.id && withParent(c)).map((c) => c.id) }));
}

/** Open-task counts for the smart lists (Completed has none). */
export function smartCounts(tasks: Task[], lists: List[], now: Date): Record<Exclude<SmartList, 'completed' | 'trash'>, number> {
  const count = (key: SmartList) => tasksFor({ kind: 'smart', key }, tasks, lists, now).open.length;
  return {
    today: count('today'),
    tomorrow: count('tomorrow'),
    week: count('week'),
    inbox: count('inbox'),
    all: count('all'),
    waiting: count('waiting'),
  };
}

export type GroupBy = 'date' | 'priority' | 'list' | 'person' | 'none';

export const GROUP_LABEL: Record<GroupBy, string> = { date: 'Date', priority: 'Priority', list: 'List', person: 'Person', none: 'None' };

/** TickTick's "Sort by": the order inside each section. */
export type SortBy = 'date' | 'priority' | 'title';

export const SORT_LABEL: Record<SortBy, string> = { date: 'Date', priority: 'Priority', title: 'Title' };

/** How a list is grouped until the owner picks otherwise: Waiting for by person, the rest by date. */
export function defaultGroup(ref: ListRef): GroupBy {
  return ref.kind === 'smart' && ref.key === 'waiting' ? 'person' : 'date';
}

export type Section<T> = { key: string; title: string; tone?: 'danger'; tasks: T[] };

type DateBucket = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'none';

const DATE_TITLE: Record<DateBucket, string> = {
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'Next 7 days',
  later: 'Later',
  none: 'No date',
};

const DATE_ORDER: DateBucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'none'];

/**
 * By date: date, then timed before untimed by time, then quadrant, then newest capture. By
 * priority: quadrant first, then the same. By title: A to Z.
 */
function compareTasks(now: Date, sortBy: SortBy = 'date') {
  const q = new Map<string, Quadrant>();
  const quadrant = (t: Task) => {
    let v = q.get(t.id);
    if (v === undefined) {
      v = quadrantOf(t, now).quadrant;
      q.set(t.id, v);
    }
    return v;
  };
  const byDate = (a: Task, b: Task) =>
    (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
    (a.dueTime ?? a.startTime ?? '99').localeCompare(b.dueTime ?? b.startTime ?? '99') ||
    quadrant(a) - quadrant(b) ||
    Date.parse(b.capturedAt) - Date.parse(a.capturedAt) ||
    a.id.localeCompare(b.id);
  if (sortBy === 'priority') return (a: Task, b: Task) => quadrant(a) - quadrant(b) || byDate(a, b);
  if (sortBy === 'title') return (a: Task, b: Task) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) || byDate(a, b);
  return byDate;
}

const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Wednesday, 30 Dec": a day's section title in Next 7 days. */
function dayTitle(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${WEEKDAY_LONG[new Date(y, m - 1, d).getDay()]}, ${d} ${MONTH_SHORT[m - 1]}`;
}

/**
 * A list's open tasks in titled sections, empty ones left out, each sorted by `sortBy`. By date:
 * Overdue, Today, Tomorrow, Next 7 days, Later, No date (on Today everything not overdue is
 * "Today": it is there because it started or was captured today; with `days`, as in TickTick's
 * Next 7 days, each later day is its own section, and an undated task goes on the day it
 * starts). By priority: the four quadrants. By list:
 * Inbox, then the lists by name. By person (waiting tasks, S-11): each person, the ones with a
 * follow-up due first, marked "N to follow up".
 */
export function groupTasks<T extends Task>(
  tasks: T[],
  by: GroupBy,
  { now, lists, todayOnly = false, days = false, sortBy = 'date' }: { now: Date; lists: List[]; todayOnly?: boolean; days?: boolean; sortBy?: SortBy },
): Section<T>[] {
  if (by === 'person') {
    const waiting = tasks.filter((t) => t.waitingFor !== null);
    const groups = waitingGroups(waiting, localDay(now)).map((g) => ({
      key: `p-${g.person.toLowerCase()}`,
      title: g.late > 0 ? `${g.person} · ${g.late} to follow up` : g.person,
      ...(g.late > 0 ? { tone: 'danger' as const } : {}),
      tasks: g.tasks,
    }));
    const others = tasks.filter((t) => t.waitingFor === null);
    return others.length ? [...groups, { key: 'p-none', title: 'Not waiting', tasks: [...others].sort(compareTasks(now, sortBy)) }] : groups;
  }
  const sorted = [...tasks].sort(compareTasks(now, sortBy));
  if (by === 'none') return sorted.length ? [{ key: 'all', title: '', tasks: sorted }] : [];
  if (by === 'priority') {
    return ([1, 2, 3, 4] as Quadrant[])
      .map((quadrant) => ({ key: `q${quadrant}`, title: QUADRANT_LABEL[quadrant], tasks: sorted.filter((t) => quadrantOf(t, now).quadrant === quadrant) }))
      .filter((s) => s.tasks.length > 0);
  }
  if (by === 'list') {
    const ids = liveListIds(lists);
    const names = new Map(lists.map((l) => [l.id, displayName(l.name)]));
    const groups = new Map<string | null, T[]>();
    for (const t of sorted) {
      const id = liveListId(t, ids);
      groups.set(id, [...(groups.get(id) ?? []), t]);
    }
    return [...groups.entries()]
      .map(([id, inList]) => ({ key: id ?? 'inbox', title: id ? (names.get(id) ?? 'List') : 'Inbox', tasks: inList }))
      .sort((a, b) => (a.key === 'inbox' ? -1 : b.key === 'inbox' ? 1 : a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })));
  }
  const today = localDay(now);
  const tomorrow = shift(now, 1);
  const weekEnd = shift(now, 7);
  if (days) {
    // Next 7 days: Overdue, then one section per day that has tasks.
    const byDay = new Map<string, T[]>();
    for (const t of sorted) {
      // By due day; a task due after the week shows on the day it starts.
      const d = t.dueDate !== null && t.dueDate <= weekEnd ? t.dueDate : (t.startDate ?? t.dueDate);
      const k = t.dueDate !== null && t.dueDate < today ? 'overdue' : d === null || d < today ? today : d;
      byDay.set(k, [...(byDay.get(k) ?? []), t]);
    }
    return [...byDay.entries()]
      .sort(([a], [b]) => (a === 'overdue' ? -1 : b === 'overdue' ? 1 : a.localeCompare(b)))
      .map(([k, inDay]) => ({
        key: k,
        title: k === 'overdue' ? DATE_TITLE.overdue : k === today ? DATE_TITLE.today : k === tomorrow ? DATE_TITLE.tomorrow : dayTitle(k),
        ...(k === 'overdue' ? { tone: 'danger' as const } : {}),
        tasks: inDay,
      }));
  }
  const bucket = (t: Task): DateBucket => {
    const d = t.dueDate;
    if (d !== null && d < today && !t.completedAt) return 'overdue';
    if (todayOnly) return 'today';
    if (d === null) return t.startDate !== null && t.startDate <= today ? 'today' : 'none';
    if (d === today) return 'today';
    if (d === tomorrow) return 'tomorrow';
    return d <= weekEnd ? 'week' : 'later';
  };
  const groups = new Map<DateBucket, T[]>();
  for (const t of sorted) {
    const b = bucket(t);
    groups.set(b, [...(groups.get(b) ?? []), t]);
  }
  return DATE_ORDER.filter((b) => groups.has(b)).map((b) => ({
    key: b,
    title: DATE_TITLE[b],
    ...(b === 'overdue' ? { tone: 'danger' as const } : {}),
    tasks: groups.get(b) as T[],
  }));
}

/** A section's tasks with each subtask under its parent when the parent is in the same section. */
export function withSubtasks<T extends Task>(tasks: T[]): { task: T; children: T[] }[] {
  const ids = new Set(tasks.map((t) => t.id));
  const children = new Map<string, T[]>();
  for (const t of tasks) {
    if (t.parentId && t.parentId !== t.id && ids.has(t.parentId)) children.set(t.parentId, [...(children.get(t.parentId) ?? []), t]);
  }
  return tasks.filter((t) => !(t.parentId && t.parentId !== t.id && ids.has(t.parentId))).map((task) => ({ task, children: children.get(task.id) ?? [] }));
}
