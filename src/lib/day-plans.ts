// Day plans (S-05): the owner's choices for one day — approved task order, pinned start times,
// approval time. The plan itself is built on the device from tasks, meetings and hours; this
// row only holds what the owner decided. Rules mirror the server's sync.apply_day_plan_change.
import { firstKeptDay } from '@/lib/meetings';
import { hhmm } from '@/lib/settings';
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import { idSet } from '@/lib/tasks';

export type DayPlan = {
  id: string;
  planDate: string;
  taskOrder: string[];
  /** Task id → pinned start "HH:MM". */
  pins: Record<string, string>;
  approvedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type DayPlanFields = Partial<{ task_order: string[]; pins: Record<string, string>; approved_at: string | null }>;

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
  columns: 'id, plan_date, task_order, pins, approved_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    planDate: row.plan_date as string,
    taskOrder: idSet(row.task_order),
    pins: pinsOf(row.pins),
    approvedAt: (row.approved_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { task_order: 'taskOrder', pins: 'pins', approved_at: 'approvedAt' },
  create: (id, fields) =>
    typeof fields.plan_date === 'string'
      ? {
          id,
          planDate: fields.plan_date,
          taskOrder: idSet(fields.task_order),
          pins: pinsOf(fields.pins),
          approvedAt: (fields.approved_at as string | null | undefined) ?? null,
        }
      : null,
  normalise: (row) => ({ ...row, taskOrder: idSet(row.taskOrder), pins: pinsOf(row.pins) }),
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
  const key = `${ownerId}|day_plan|${planDate}`;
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
