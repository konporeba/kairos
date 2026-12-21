// Projects and goals (S-25, FR-017). A task has at most one project, a project at most one goal;
// an unknown (not synced yet) or deleted target reads as none. A subtask belongs to its parent's
// project. Both sync like lists; the rules mirror the server's sync.apply_project_change and
// sync.apply_goal_change: the owner alone changes them.
import { buildForecastContext, type ForecastContext, type ForecastInput, forecastGroup, type GroupForecast, HORIZON_DAYS } from '@/lib/forecast';
import { expandName } from '@/lib/lists';
import { addDays, daysBetween } from '@/lib/postponements';
import { lastWorkDayBefore, promisedDay } from '@/lib/ready-by';
import type { Settings } from '@/lib/settings';
import { type Change, type EntityDef, type ServerRow, type Source, wins } from '@/lib/sync-model';
import { listTasks, liveParent, localDay, type Task } from '@/lib/tasks';
import { isWaiting } from '@/lib/waiting';

export type Goal = {
  id: string;
  name: string;
  /** "YYYY-MM-DD" */
  targetOn: string | null;
  completedAt: string | null;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type Project = {
  id: string;
  name: string;
  /** null, unknown or deleted = no goal. */
  goalId: string | null;
  /** "YYYY-MM-DD"; finishing on the day itself is on time. */
  deadlineOn: string | null;
  /** When it was created or last reopened (ISO): the stalled clock starts here. */
  startedAt: string;
  /** Newest completion among its tasks, kept by the server (the device drops old completed tasks). */
  lastCompletedAt: string | null;
  completedAt: string | null;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type GoalFields = Partial<{ name: string; target_on: string | null; completed_at: string | null; deleted_at: string | null }>;
export type ProjectFields = Partial<{
  name: string;
  goal_id: string | null;
  deadline_on: string | null;
  started_at: string;
  completed_at: string | null;
  deleted_at: string | null;
}>;

/** Deleted projects and goals stay on the device this long, so Undo still finds them. */
const DELETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

const keep = (row: { deletedAt: string | null }, now: Date) =>
  row.deletedAt === null || now.getTime() - Date.parse(row.deletedAt) <= DELETED_KEPT_MS;
const fullFetchFilters = (now: Date) => [
  `deleted_at.is.null,deleted_at.gte.${new Date(now.getTime() - DELETED_KEPT_MS).toISOString()}`,
];

/** Like the server: a change from the AI never applies. */
const ownerOnly = (row: Goal | Project, field: string, change: Change) =>
  change.source === 'owner' && wins(change.edited_at, change.source, row.fieldEditedAt[field], row.fieldSource[field]);

const text = (value: unknown) => (value as string | null | undefined) ?? null;
const stamps = (row: ServerRow) => ({
  fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
  fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
});

export const goalEntity: EntityDef<Goal> = {
  name: 'goal',
  table: 'goals',
  columns: 'id, name, target_on, completed_at, deleted_at, field_edited_at, field_source, updated_at',
  fromRow: (row) => ({
    id: row.id as string,
    name: row.name as string,
    targetOn: text(row.target_on),
    completedAt: text(row.completed_at),
    deletedAt: text(row.deleted_at),
    ...stamps(row),
  }),
  fieldToKey: { name: 'name', target_on: 'targetOn', completed_at: 'completedAt', deleted_at: 'deletedAt' },
  create: (id, fields) =>
    fields.name === undefined
      ? null
      : {
          id,
          name: fields.name as string,
          targetOn: text(fields.target_on),
          completedAt: text(fields.completed_at),
          deletedAt: text(fields.deleted_at),
        },
  expand: expandName,
  mayApply: ownerOnly,
  normalise: (row) => row,
  keep,
  fullFetchFilters,
};

export const projectEntity: EntityDef<Project> = {
  name: 'project',
  table: 'projects',
  columns:
    'id, name, goal_id, deadline_on, started_at, last_completed_at, completed_at, deleted_at, field_edited_at, field_source, updated_at',
  fromRow: (row) => ({
    id: row.id as string,
    name: row.name as string,
    goalId: text(row.goal_id),
    deadlineOn: text(row.deadline_on),
    startedAt: row.started_at as string,
    lastCompletedAt: text(row.last_completed_at),
    completedAt: text(row.completed_at),
    deletedAt: text(row.deleted_at),
    ...stamps(row),
  }),
  // last_completed_at is the server's: no change carries it.
  fieldToKey: {
    name: 'name',
    goal_id: 'goalId',
    deadline_on: 'deadlineOn',
    started_at: 'startedAt',
    completed_at: 'completedAt',
    deleted_at: 'deletedAt',
  },
  // createProject always sends started_at.
  create: (id, fields) =>
    fields.name === undefined || typeof fields.started_at !== 'string'
      ? null
      : {
          id,
          name: fields.name as string,
          goalId: text(fields.goal_id),
          deadlineOn: text(fields.deadline_on),
          startedAt: fields.started_at,
          lastCompletedAt: null,
          completedAt: text(fields.completed_at),
          deletedAt: text(fields.deleted_at),
        },
  expand: expandName,
  mayApply: ownerOnly,
  normalise: (row) => row,
  keep,
  fullFetchFilters,
};

/** Neither completed nor deleted. */
export const isActive = (row: Pick<Project | Goal, 'completedAt' | 'deletedAt'>): boolean =>
  row.completedAt === null && row.deletedAt === null;

/** The task's project when it is not deleted (it may be completed); a subtask of a live parent has its parent's. */
export function projectOf<P extends Project>(
  task: Pick<Task, 'parentId' | 'projectId'>,
  taskById: Map<string, Task>,
  projectById: Map<string, P>,
): P | null {
  const { projectId } = liveParent(task, taskById) ?? task;
  const project = projectId == null ? undefined : projectById.get(projectId);
  return project && project.deletedAt === null ? project : null;
}

// --- Health ------------------------------------------------------------------------------------

/** Days without a completion after which a project is stalled. */
export const STALLED_DAYS = 14;

export type HealthLabel = 'on-track' | 'at-risk' | 'stalled';

export type ProjectHealth = {
  label: HealthLabel;
  /** On track, but the bad case misses the deadline. */
  tight: boolean;
  /** Days since the last completion, or since it was created or reopened. */
  idleDays: number;
  /** Open tasks, without the subtasks of an open one. */
  openCount: number;
  /** Who its waiting tasks wait on, "Anna" or "Anna and 2 others"; null when none waits. */
  waitingOn: string | null;
  /** One line saying why, shown as it is. */
  reason: string;
};

/** Every project's tasks that are not deleted, subtasks included. */
export function tasksByProject<T extends Task>(tasks: readonly T[], projects: readonly Project[]): Map<string, T[]> {
  const taskById = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const found = new Map<string, T[]>();
  for (const task of tasks) {
    const id = task.deletedAt ? undefined : projectOf(task, taskById, projectById)?.id;
    if (id === undefined) continue;
    const own = found.get(id);
    if (own) own.push(task);
    else found.set(id, [task]);
  }
  return found;
}

/** The tasks without those whose parent is among them. */
function withoutCovered<T extends Task>(tasks: T[]): T[] {
  const ids = new Set(tasks.map((t) => t.id));
  return tasks.filter((t) => t.parentId == null || t.parentId === t.id || !ids.has(t.parentId));
}

function namesOf(waiting: Task[]): string | null {
  const people = new Map<string, string>();
  for (const t of [...waiting].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id))) {
    const name = t.waitingFor as string;
    if (!people.has(name.toLocaleLowerCase())) people.set(name.toLocaleLowerCase(), name);
  }
  const [first, ...others] = people.values();
  if (first === undefined) return null;
  return others.length === 0 ? first : `${first} and ${others.length} ${others.length === 1 ? 'other' : 'others'}`;
}

/**
 * How a project stands (FR-017); null once it is completed or deleted. `tasks` are its own (see
 * `tasksByProject`). `finish` says when its open work is done; only asked when there is a deadline
 * and work that waits on nobody. Finishing on the deadline day is on time.
 */
export function projectHealth(
  project: Project,
  tasks: readonly Task[],
  finish: (members: Task[]) => GroupForecast,
  now: Date,
  settings: Pick<Settings, 'workDays'>,
): ProjectHealth | null {
  if (!isActive(project)) return null;
  const today = localDay(now);

  const completions = tasks.flatMap((t) => (t.completedAt && !t.deletedAt ? [t.completedAt] : []));
  const since = [project.startedAt, ...(project.lastCompletedAt ? [project.lastCompletedAt] : []), ...completions];
  const lastMove = localDay(new Date(Math.max(...since.map((at) => Date.parse(at)))));
  const idleDays = Math.max(0, daysBetween(lastMove, today));
  const idle = idleDays >= STALLED_DAYS;
  const nothingDone = `nothing done for ${idleDays} days`;

  const open = tasks.filter((t) => !t.completedAt && !t.deletedAt);
  const waiting = open.filter(isWaiting);
  const members = withoutCovered(open.filter((t) => !isWaiting(t)));
  const openCount = withoutCovered(open).length;
  const waitingOn = namesOf(waiting);
  const health = (label: HealthLabel, reason: string, tight = false): ProjectHealth => ({
    label, tight, idleDays, openCount, waitingOn, reason,
  });

  if (openCount === 0) {
    return idle ? health('stalled', `No open tasks · ${nothingDone}`) : health('on-track', 'No open tasks');
  }

  const deadline = project.deadlineOn;
  let onTrack = `${openCount} open ${openCount === 1 ? 'task' : 'tasks'}`;
  let tight = false;
  if (deadline !== null) {
    const by = `deadline ${promisedDay(deadline)}`;
    const done = today <= deadline && members.length > 0 ? finish(members) : null;
    const checkable = deadline <= addDays(today, HORIZON_DAYS - 1);
    let risk: string | null = null;
    if (today > deadline) risk = `Deadline ${promisedDay(deadline)} has passed`;
    else if (done?.early && done.early > deadline) risk = `Finishes ${promisedDay(done.early)}, ${by}`;
    else if (done && done.early === null && checkable) risk = `More than 8 weeks of work, ${by}`;
    else if (waitingOn && today >= lastWorkDayBefore(deadline, settings)) risk = `Waits on ${waitingOn}, ${by}`;
    if (risk) return health('at-risk', idle ? `${risk} · ${nothingDone}` : risk);

    if (!done) onTrack = `Deadline ${promisedDay(deadline)}`;
    else if (done.early === null) onTrack = 'Too far ahead to check';
    else if (done.late !== null && done.late > deadline) {
      tight = true;
      onTrack = `Tight: could finish ${promisedDay(done.late)}, ${by}`;
    } else if (done.late === null && checkable) {
      tight = true;
      onTrack = `Tight: could take more than 8 weeks, ${by}`;
    } else onTrack = `Finishes ${promisedDay(done.early)}, ${by}`;
  }
  if (idle) return health('stalled', `Nothing done for ${idleDays} days`);
  if (waitingOn) onTrack += ` · ${waiting.length} ${waiting.length === 1 ? 'task waits' : 'tasks wait'} on ${waitingOn}`;
  return health('on-track', onTrack, tight);
}

/** What orders a task inside its quadrant: its due date, or its active project's deadline when sooner. */
function dueWithProject(tasks: readonly Task[], projects: readonly Project[]): (task: Task) => string | null {
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  return (task) => {
    const project = projectOf(task, taskById, projectById);
    const deadline = project && isActive(project) ? project.deadlineOn : null;
    if (deadline === null || task.dueDate === null) return deadline ?? task.dueDate;
    return deadline < task.dueDate ? deadline : task.dueDate;
  };
}

/**
 * A per-project health lookup that remembers each answer. `input` is only called, and the
 * forecast only prepared, for the first project with a deadline and open work.
 */
export function projectHealthLookup<T extends Task>(
  { tasks, projects, now, settings }: { tasks: readonly T[]; projects: readonly Project[]; now: Date; settings: Pick<Settings, 'workDays'> },
  input: () => ForecastInput<T>,
): (project: Project) => ProjectHealth | null {
  let own: Map<string, T[]> | null = null;
  let forecast: { context: ForecastContext; dueOf: (task: Task) => string | null } | null = null;
  const finish = (members: Task[]) => {
    forecast ??= { context: buildForecastContext(input()), dueOf: dueWithProject(tasks, projects) };
    return forecastGroup(members, forecast.context, forecast.dueOf);
  };
  const answers = new Map<Project, ProjectHealth | null>();
  return (project) => {
    let answer = answers.get(project);
    if (answer === undefined) {
      own ??= tasksByProject(tasks, projects);
      answer = projectHealth(project, own.get(project.id) ?? [], finish, now, settings);
      answers.set(project, answer);
    }
    return answer;
  };
}

// --- Screens -----------------------------------------------------------------------------------

/**
 * A project's rows: open tasks, then those completed in the last 7 days, ordered as in a list.
 * A subtask shows under its parent's progress, or on its own once its parent is completed.
 */
export function projectTasks<T extends Task>(tasks: readonly T[], projects: readonly Project[], projectId: string, now: Date) {
  const { open, completed } = listTasks(tasksByProject(tasks, projects).get(projectId) ?? [], now);
  const taskById = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  return { open: withoutCovered(open), completed: completed.filter((t) => !liveParent(t, taskById)) };
}

/** Lower case without accents, so "zolw" finds "Żółw". */
const plain = (text: string) => text.toLocaleLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/\p{M}/gu, '');

/** What "Add tasks" offers: open top-level tasks in another project or none, whose title contains `filter`. */
export function linkableTasks<T extends Task>(
  tasks: readonly T[],
  projects: readonly Project[],
  projectId: string,
  filter: string,
  now: Date,
): { task: T; project: Project | null }[] {
  const taskById = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const wanted = plain(filter.trim());
  return listTasks(tasks.filter((t) => !liveParent(t, taskById) && plain(t.title).includes(wanted)), now)
    .open.map((task) => ({ task, project: projectOf(task, taskById, projectById) }))
    .filter(({ project }) => project?.id !== projectId);
}

type HealthOf = (project: Project) => ProjectHealth | null;

const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1);
/** "YYYY-MM-DD" order, none last. */
const byDay = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);

const URGENCY: Record<HealthLabel, number> = { 'at-risk': 0, stalled: 1, 'on-track': 2 };

/** At risk first, then stalled, then on track; then by deadline (none last) and name. */
export function sortProjects<P extends Project>(projects: readonly P[], health: HealthOf): P[] {
  const rank = (p: Project) => URGENCY[health(p)?.label ?? 'on-track'];
  return [...projects].sort((a, b) => rank(a) - rank(b) || byDay(a.deadlineOn, b.deadlineOn) || byName(a, b));
}

/** What Today's card lists: at-risk projects by deadline, then stalled ones, longest idle first; ties by name. */
export function projectsInTrouble<P extends Project>(projects: readonly P[], health: HealthOf): { project: P; health: ProjectHealth }[] {
  const rows = projects.flatMap((project) => {
    const own = isActive(project) ? health(project) : null;
    return own && own.label !== 'on-track' ? [{ project, health: own }] : [];
  });
  return rows.sort(
    (a, b) =>
      URGENCY[a.health.label] - URGENCY[b.health.label] ||
      (a.health.label === 'at-risk'
        ? byDay(a.project.deadlineOn, b.project.deadlineOn)
        : b.health.idleDays - a.health.idleDays) ||
      byName(a.project, b.project),
  );
}

/** "1 project at risk", "2 projects stalled" or "3 projects: 1 at risk, 2 stalled". */
export function troubleHeadline(rows: readonly { health: ProjectHealth }[]): string {
  const atRisk = rows.filter((r) => r.health.label === 'at-risk').length;
  const stalled = rows.length - atRisk;
  const projects = `${rows.length} ${rows.length === 1 ? 'project' : 'projects'}`;
  if (stalled === 0) return `${projects} at risk`;
  if (atRisk === 0) return `${projects} stalled`;
  return `${projects}: ${atRisk} at risk, ${stalled} stalled`;
}

/** "3 projects · 1 at risk · 1 stalled", for active projects. */
export function countLine(projects: readonly Project[], health: HealthOf): string {
  const count = (label: HealthLabel) => projects.filter((p) => health(p)?.label === label).length;
  const [atRisk, stalled] = [count('at-risk'), count('stalled')];
  return [
    projects.length === 0 ? 'No active projects' : `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`,
    ...(atRisk ? [`${atRisk} at risk`] : []),
    ...(stalled ? [`${stalled} stalled`] : []),
  ].join(' · ');
}

/** The project's goal unless it is deleted or unknown; it may be completed. */
export function goalOf<G extends Goal>(project: Pick<Project, 'goalId'>, goals: readonly G[]): G | null {
  return goals.find((g) => g.id === project.goalId && g.deletedAt === null) ?? null;
}

/** Goals to pick from: active ones by target date and name, plus `current` even when completed. */
export function goalChoices<G extends Goal>(goals: readonly G[], current: string | null): G[] {
  return goals
    .filter((g) => isActive(g) || (g.id === current && g.deletedAt === null))
    .sort((a, b) => byDay(a.targetOn, b.targetOn) || byName(a, b));
}

/** Projects to pick from: active ones by name, plus `current` even when completed. */
export function projectChoices<P extends Project>(projects: readonly P[], current: string | null): P[] {
  return projects.filter((p) => isActive(p) || (p.id === current && p.deletedAt === null)).sort(byName);
}

export type ProjectSections<P extends Project, G extends Goal> = {
  /** Active goals, completed ones that still have active projects, then "No goal" (null) when it has any. */
  sections: { goal: G | null; projects: P[] }[];
  completedGoals: G[];
  completedProjects: P[];
};

/** The Projects screen: active projects under their goals, and what is completed. */
export function projectSections<P extends Project, G extends Goal>(
  projects: readonly P[],
  goals: readonly G[],
  health: HealthOf,
): ProjectSections<P, G> {
  const byGoal = new Map<string | null, P[]>();
  for (const p of projects) {
    if (!isActive(p)) continue;
    const id = goalOf(p, goals)?.id ?? null;
    byGoal.set(id, [...(byGoal.get(id) ?? []), p]);
  }
  const live = goals.filter((g) => g.deletedAt === null).sort((a, b) => byDay(a.targetOn, b.targetOn) || byName(a, b));
  const shown = live.filter((g) => isActive(g) || byGoal.has(g.id));
  const loose = byGoal.get(null);
  const latest = <R extends Project | Goal>(a: R, b: R) =>
    Date.parse(b.completedAt as string) - Date.parse(a.completedAt as string) || byName(a, b);
  return {
    sections: [
      ...shown.map((goal) => ({ goal, projects: sortProjects(byGoal.get(goal.id) ?? [], health) })),
      ...(loose ? [{ goal: null, projects: sortProjects(loose, health) }] : []),
    ],
    completedGoals: live.filter((g) => !shown.includes(g)).sort(latest),
    completedProjects: projects.filter((p) => p.completedAt !== null && p.deletedAt === null).sort(latest),
  };
}
