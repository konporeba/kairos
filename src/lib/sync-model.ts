// What every synced kind of data shares. A change sets some fields of one row of one entity;
// the server's apply_changes and the device's overlay merge it by the same rule: per field,
// the later edit wins (equal = replay, ignored), and a change from the AI never overwrites a
// field the owner set. An entity describes its table, its fields and its own small rules;
// adding one (lists, tags, …) means declaring it, not writing another sync engine.

/** Who made a change. Everything the owner does in the app is 'owner'; the AI's (S-04) is 'ai'. */
export type Source = 'owner' | 'ai';

/** Kinds of data that sync. */
export type EntityName = 'task' | 'folder' | 'list' | 'tag' | 'ai_change' | 'setting' | 'meeting' | 'day_plan' | 'postponement' | 'week_plan' | 'meeting_note' | 'time_entry' | 'plan_day' | 'ready_by_share' | 'goal' | 'project' | 'report_takeaway' | 'weekly_review' | 'task_attachment' | 'habit' | 'habit_checkin';

/** One queued change; mirrors the apply_changes change shape. `id` identifies the change itself. */
export type Change = {
  id: string;
  entity: EntityName;
  row_id: string;
  edited_at: string;
  source: Source;
  /** Server field names → new values. */
  fields: Record<string, unknown>;
};

/** What every synced row carries besides its own fields. */
export type SyncRow = {
  id: string;
  /** Per field (server field names), the time of the edit that set it (ISO). */
  fieldEditedAt: Record<string, string>;
  /** Per field (server field names), who set it. */
  fieldSource: Record<string, Source>;
};

export type Pending<T> = T & { pending: boolean };

/** A server row as PostgREST or apply_changes returns it (snake_case). */
export type ServerRow = Record<string, unknown>;

export type EntityDef<T extends SyncRow> = {
  name: EntityName;
  /** Server table. */
  table: string;
  /** Columns to select, comma-separated (must include updated_at, field_edited_at, field_source). */
  columns: string;
  fromRow(row: ServerRow): T;
  /** Server field name → model key, for every field a change may carry. */
  fieldToKey: Record<string, keyof T & string>;
  /** A new row from a change's fields, or null when they lack what an insert needs. */
  create(id: string, fields: Record<string, unknown>): Omit<T, 'fieldEditedAt' | 'fieldSource'> | null;
  /**
   * Rewrites a change's fields before merging, as the server does (e.g. a retired field still
   * queued by an older release). `isNew`: the row does not exist yet.
   */
  expand?(fields: Record<string, unknown>, isNew: boolean): Record<string, unknown>;
  /**
   * Whether `change` may set `field` on `row`, when the entity has rules beyond `wins` (the
   * server's merge has the same rules). Default: `wins` on the field's stamp and source.
   */
  mayApply?(row: T, field: string, change: Change, fields: Record<string, unknown>): boolean;
  /** Rules spanning fields, applied after every merge, the same as the server applies them. */
  normalise(row: T): T;
  /** Rows the device keeps between full fetches (the rest are pruned after a sync). */
  keep(row: T, now: Date): boolean;
  /** PostgREST `or` filters for the full fetch: the same window `keep` applies. */
  fullFetchFilters(now: Date): string[];
};

/** Whether a change stamped `editedAt` by `source` may set a field with this stamp and source. */
export function wins(editedAt: string, source: Source, stamp: string | undefined, stampSource: Source | undefined): boolean {
  if (source === 'ai' && stampSource === 'owner') return false;
  return stamp === undefined || Date.parse(editedAt) > Date.parse(stamp);
}

/**
 * Rows with the entity's queued changes applied in order. A change for a row not present
 * creates it when it carries what an insert needs. Every row with a queued change is pending.
 */
export function overlay<T extends SyncRow>(def: EntityDef<T>, rows: T[], outbox: Change[]): Pending<T>[] {
  const byId = new Map<string, Pending<T>>(rows.map((r) => [r.id, { ...def.normalise(r), pending: false }]));

  for (const change of outbox) {
    if (change.entity !== def.name) continue;
    const existing = byId.get(change.row_id);
    const fields = def.expand ? def.expand(change.fields, !existing) : change.fields;
    const names = Object.keys(fields);

    if (!existing) {
      const created = def.create(change.row_id, fields);
      if (!created) continue;
      const row = {
        ...created,
        fieldEditedAt: Object.fromEntries(names.map((k) => [k, change.edited_at])),
        fieldSource: Object.fromEntries(names.map((k) => [k, change.source])),
      } as T;
      byId.set(change.row_id, { ...def.normalise(row), pending: true });
      continue;
    }

    const next = {
      ...existing,
      fieldEditedAt: { ...existing.fieldEditedAt },
      fieldSource: { ...existing.fieldSource },
    } as Pending<T>;
    for (const field of names) {
      const key = def.fieldToKey[field];
      if (!key) continue;
      const allowed = def.mayApply
        ? def.mayApply(next, field, change, fields)
        : wins(change.edited_at, change.source, next.fieldEditedAt[field], next.fieldSource[field]);
      if (!allowed) continue;
      (next as Record<string, unknown>)[key] = fields[field] ?? null;
      next.fieldEditedAt[field] = change.edited_at;
      next.fieldSource[field] = change.source;
    }
    byId.set(change.row_id, { ...def.normalise(next), pending: true });
  }

  return [...byId.values()];
}

/** Server rows replace the device's copies by id; others stay. */
export function mergeRows<T extends SyncRow>(rows: T[], incoming: T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const row of incoming) byId.set(row.id, row);
  return [...byId.values()];
}
