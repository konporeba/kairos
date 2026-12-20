// The owner's last week-plan approval (S-09): which candidate tasks they saw and which they
// left out, so every device knows what is new since. One row per owner, its id is the owner id.
// The plan itself is built on the device (week-plan.ts). Rules mirror the server's
// sync.apply_week_plan_change; the AI never writes it.
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import { idSet } from '@/lib/tasks';

export type WeekPlan = {
  id: string;
  /** "YYYY-MM-DD": the first day of the approved window. */
  firstDay: string | null;
  approvedAt: string | null;
  /** Every candidate the owner saw at approval. */
  taskIds: string[];
  /** Candidates the owner left out. */
  leftOut: string[];
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type WeekPlanFields = Partial<{
  first_day: string | null;
  approved_at: string | null;
  task_ids: string[];
  left_out: string[];
}>;

const dayOrNull = (value: unknown): string | null =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;

export const weekPlanEntity: EntityDef<WeekPlan> = {
  name: 'week_plan',
  table: 'week_plans',
  columns: 'id, first_day, approved_at, task_ids, left_out, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    firstDay: dayOrNull(row.first_day),
    approvedAt: (row.approved_at as string | null) ?? null,
    taskIds: idSet(row.task_ids),
    leftOut: idSet(row.left_out),
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { first_day: 'firstDay', approved_at: 'approvedAt', task_ids: 'taskIds', left_out: 'leftOut' },
  create: (id, fields) => ({
    id,
    firstDay: dayOrNull(fields.first_day),
    approvedAt: (fields.approved_at as string | null | undefined) ?? null,
    taskIds: idSet(fields.task_ids),
    leftOut: idSet(fields.left_out),
  }),
  normalise: (row) => ({ ...row, firstDay: dayOrNull(row.firstDay), taskIds: idSet(row.taskIds), leftOut: idSet(row.leftOut) }),
  keep: () => true,
  fullFetchFilters: () => [],
};

/** The owner's week plan, or null before the first approval is stored. */
export function weekPlanOf<T extends WeekPlan>(rows: T[]): T | null {
  return rows[0] ?? null;
}
