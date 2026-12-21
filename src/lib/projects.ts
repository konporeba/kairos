// Projects and goals (S-25, FR-017). A task has at most one project, a project at most one goal;
// an unknown (not synced yet) or deleted target reads as none. A subtask belongs to its parent's
// project. Both sync like lists; the rules mirror the server's sync.apply_project_change and
// sync.apply_goal_change: the owner alone changes them.
import { expandName } from '@/lib/lists';
import { type Change, type EntityDef, type ServerRow, type Source, wins } from '@/lib/sync-model';
import { liveParent, type Task } from '@/lib/tasks';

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
