// Day plans (S-05): the owner's choices for one day — approved task order, pinned start times,
// approval time. The plan itself is built on the device from tasks, meetings and hours; this
// row only holds what the owner decided. Rules mirror the server's sync.apply_day_plan_change.
// S-22 adds what the day's plan committed to (plannedIds / q1Ids: every approval adds its slotted
// tasks; the server keeps the union), a day off, and the wrap-up (wrappedAt, set once; the same
// change lists the tasks to move in wrap_moves, which only this device keeps until it syncs).
import { firstKeptDay } from '@/lib/meetings';
import { hhmm } from '@/lib/settings';
import { type EntityDef, type ServerRow, type Source, wins } from '@/lib/sync-model';
import { idSet } from '@/lib/tasks';

export type DayPlan = {
  id: string;
  planDate: string;
  taskOrder: string[];
  /** Task id → pinned start "HH:MM". */
  pins: Record<string, string>;
  approvedAt: string | null;
  /** Every task that had a time slot at an approval of this day (S-22); only grows. */
  plannedIds: string[];
  /** The planned tasks that were Q1 when approved (S-22); only grows. */
  q1Ids: string[];
  /** The day doesn't count for the streak (S-22). */
  dayOff: boolean;
  /** When the owner approved the wrap-up (S-22); set once. */
  wrappedAt: string | null;
  /** Tasks the wrap-up moves, until the server has moved them (device only; the server doesn't store it). */
  wrapMoves: string[];
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type DayPlanFields = Partial<{
  task_order: string[];
  pins: Record<string, string>;
  approved_at: string | null;
  planned_ids: string[];
  q1_ids: string[];
  day_off: boolean;
  wrapped_at: string;
  wrap_moves: string[];
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pins as the server keeps them: uuid → "HH:MM"; anything else dropped. */
export function pinsOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [id, time] of Object.entries(value as Record<string, unknown>)) {
    const t = typeof time === 'string' && /^\d{2}:\d{2}$/.test(time) ? hhmm(time) : null;
    if (UUID.test(id) && t) out[id] = t;
  }
  return out;
}

export const dayPlanEntity: EntityDef<DayPlan> = {
  name: 'day_plan',
  table: 'day_plans',
  columns: 'id, plan_date, task_order, pins, approved_at, planned_ids, q1_ids, day_off, wrapped_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    planDate: row.plan_date as string,
    taskOrder: idSet(row.task_order),
    pins: pinsOf(row.pins),
    approvedAt: (row.approved_at as string | null) ?? null,
    plannedIds: idSet(row.planned_ids),
    q1Ids: idSet(row.q1_ids),
    dayOff: row.day_off === true,
    wrappedAt: (row.wrapped_at as string | null) ?? null,
    wrapMoves: [],
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: {
    task_order: 'taskOrder',
    pins: 'pins',
    approved_at: 'approvedAt',
    planned_ids: 'plannedIds',
    q1_ids: 'q1Ids',
    day_off: 'dayOff',
    wrapped_at: 'wrappedAt',
    wrap_moves: 'wrapMoves',
  },
  create: (id, fields) =>
    typeof fields.plan_date === 'string'
      ? {
          id,
          planDate: fields.plan_date,
          taskOrder: idSet(fields.task_order),
          pins: pinsOf(fields.pins),
          approvedAt: (fields.approved_at as string | null | undefined) ?? null,
          plannedIds: idSet(fields.planned_ids),
          q1Ids: idSet(fields.q1_ids),
          dayOff: fields.day_off === true,
          wrappedAt: (fields.wrapped_at as string | null | undefined) ?? null,
          wrapMoves: fields.wrapped_at ? idSet(fields.wrap_moves) : [],
        }
      : null,
  // The sets always apply: the device sends the union it knows and the server merges them.
  // wrapped_at is set once; wrap_moves comes only with it.
  mayApply(row, field, change, fields) {
    if (field === 'planned_ids' || field === 'q1_ids') return true;
    if (field === 'wrapped_at') return row.wrappedAt === null && typeof fields.wrapped_at === 'string';
    // Fields apply in order, so wrapped_at may already be set by this same change.
    if (field === 'wrap_moves') {
      return typeof fields.wrapped_at === 'string' && (row.wrappedAt === null || row.wrappedAt === fields.wrapped_at);
    }
    return wins(change.edited_at, change.source, row.fieldEditedAt[field], row.fieldSource[field]);
  },
  normalise: (row) => ({
    ...row,
    taskOrder: idSet(row.taskOrder),
    pins: pinsOf(row.pins),
    plannedIds: idSet(row.plannedIds),
    q1Ids: idSet(row.q1Ids),
    dayOff: row.dayOff === true,
    wrapMoves: idSet(row.wrapMoves),
  }),
  // Two weeks back, and every day ahead (planned days off).
  keep: (row, now) => row.planDate >= firstKeptDay(now),
  fullFetchFilters: (now) => [`plan_date.gte.${firstKeptDay(now)}`],
};

/** 32-bit FNV-1a of a string, from a seed. */
function fnv(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The id of the owner's plan for a day: the same on every device, so two devices planning one
 * day offline write to one row (uuid-shaped, version 4 and variant bits set).
 */
export function dayPlanId(ownerId: string, planDate: string): string {
  return stableId(`${ownerId}|day_plan|${planDate}`);
}

/**
 * A uuid-shaped id from a key, the same on every device (FNV-1a, four seeds; version 4 and
 * variant bits set). The server's sync.weekly_review_id computes the same for weekly reviews.
 */
export function stableId(key: string): string {
  const hex = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b]
    .map((seed) => fnv(key, seed).toString(16).padStart(8, '0'))
    .join('');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The plan stored for a day, if any. */
export function planFor<T extends DayPlan>(plans: T[], planDate: string): T | null {
  return plans.find((p) => p.planDate === planDate) ?? null;
}
