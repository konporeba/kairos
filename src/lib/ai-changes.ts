// The AI change log on the device: every field the AI changed (kind 'applied', undoable from
// its before value) or proposes (kind 'suggested', one tap to accept). Rows are written only
// by the server (public.apply_ai_sort); the owner changes only their status, which syncs like
// any field. Pure selectors here; the engine turns undo/accept into owner changes.
import { dayLabel } from '@/lib/calendar-import';
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import { type Task, taskEntity, waitingName } from '@/lib/tasks';

export type AiChangeKind = 'applied' | 'suggested';
export type AiChangeStatus = 'active' | 'undone' | 'accepted' | 'dismissed' | 'superseded';

/** Task fields the AI may set (server field names). */
export type AiField = 'title' | 'list_id' | 'tag_ids' | 'important' | 'urgent' | 'keywords' | 'research_hint';

export type AiChange = {
  id: string;
  /** The task it changed. */
  rowId: string;
  field: string;
  /** Server values (JSON) before and after: for a suggestion, the current and proposed value. */
  before: unknown;
  after: unknown;
  confidence: number | null;
  model: string | null;
  kind: AiChangeKind;
  status: AiChangeStatus;
  /** One AI run on one task (fields changed together). */
  batchId: string | null;
  createdAt: string;
  /** The AI tool that made this change (S-18, kairos-mcp); null for the app's own AI. */
  clientId?: string | null;
  clientName?: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

type AiChangeRow = {
  id: string;
  row_id: string;
  field: string;
  before: unknown;
  after: unknown;
  confidence: number | string | null;
  model: string | null;
  kind: AiChangeKind;
  status: AiChangeStatus;
  batch_id: string | null;
  created_at: string;
  client_id?: string | null;
  client_name?: string | null;
  field_edited_at: Record<string, string> | null;
  field_source: Record<string, Source> | null;
};

const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export const aiChangeEntity: EntityDef<AiChange> = {
  name: 'ai_change',
  table: 'ai_changes',
  columns:
    'id, row_id, field, before, after, confidence, model, kind, status, batch_id, created_at, client_id, client_name, field_edited_at, field_source, updated_at',
  fromRow(raw: ServerRow) {
    const row = raw as AiChangeRow;
    return {
      id: row.id,
      rowId: row.row_id,
      field: row.field,
      before: row.before ?? null,
      after: row.after ?? null,
      confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
      model: row.model ?? null,
      kind: row.kind,
      status: row.status,
      batchId: row.batch_id ?? null,
      createdAt: row.created_at,
      clientId: row.client_id ?? null,
      clientName: row.client_name ?? null,
      fieldEditedAt: row.field_edited_at ?? {},
      fieldSource: row.field_source ?? {},
    };
  },
  fieldToKey: { status: 'status' },
  // Only the server creates log rows.
  create: () => null,
  normalise: (row) => row,
  // Open ones (pending suggestions, undoable changes), plus anything from the last 30 days.
  // Roll-overs stay active but can't be undone, and one is added per task per day it stays
  // overdue, so only the last 30 days of them are kept (the history reads postponements).
  keep: (row, now) =>
    (row.status === 'active' && !isRollover(row)) || now.getTime() - Date.parse(row.createdAt) <= KEPT_MS,
  fullFetchFilters(now) {
    const since = new Date(now.getTime() - KEPT_MS).toISOString();
    return [`and(status.eq.active,or(model.is.null,model.neq.rollover)),created_at.gte.${since}`];
  },
};

/**
 * The nightly overdue roll-over (S-06). Logged here for the record, but not undoable and not in
 * the AI activity list: a past due date never comes back; the owner picks another with Move to….
 */
export function isRollover(change: AiChange): boolean {
  return change.model === 'rollover';
}

/**
 * Meeting imports (S-12) log three kinds of row besides task fields: 'created' (applied: the
 * AI made the task; Undo deletes it), 'keep' (suggested: an unsure item, kept or deleted with
 * one tap) and 'waiting_for' (suggested: someone else's item, maybe; accepting starts waiting
 * with the manual follow-up rule). Their batch is the meeting note.
 */
export const CREATED_FIELD = 'created';
export const KEEP_FIELD = 'keep';

/** A 'created' row: the AI made this task (from a meeting). */
export function isCreated(change: Pick<AiChange, 'field'>): boolean {
  return change.field === CREATED_FIELD;
}

/**
 * A duplicate (S-16): the AI thinks this task is the same item as an open one (`after` names
 * it: { into, title }). Only the server merges (public.merge_tasks); accepting it as a field
 * would write nothing. "Not the same" dismisses it, and the pair is never suggested again.
 */
export const MERGE_FIELD = 'merge';

/** The task a merge suggestion points at, read leniently; null when `after` has no id. */
export function mergeTarget(change: Pick<AiChange, 'field' | 'after'>): { into: string; title: string } | null {
  if (change.field !== MERGE_FIELD || typeof change.after !== 'object' || change.after === null) return null;
  const { into, title } = change.after as { into?: unknown; title?: unknown };
  if (typeof into !== 'string' || !into) return null;
  return { into, title: typeof title === 'string' && title.trim() ? title : 'another task' };
}

/**
 * A suggestion with its own chip (not "field: value · Accept"): a meeting's keep? and waiting
 * for? (S-12), and a duplicate's merge (S-16).
 */
export function isMeetingSuggestion(change: Pick<AiChange, 'field' | 'kind'>): boolean {
  return change.kind === 'suggested' && (change.field === KEEP_FIELD || change.field === 'waiting_for' || change.field === MERGE_FIELD);
}

/** The person a waiting-for suggestion names, or null ("Someone else's?"). */
export function waitingCandidate(change: Pick<AiChange, 'after'>): string | null {
  return waitingName(change.after);
}

/**
 * The chip text of a meeting suggestion; a photo reading (S-14) asks keep? the same way, about
 * a photo capture it was unsure of.
 */
export function meetingSuggestionLabel(change: Pick<AiChange, 'field' | 'after'>, fromPhoto = false): string {
  if (change.field === KEEP_FIELD) return fromPhoto ? 'From photo · keep?' : 'From meeting · keep?';
  const person = waitingCandidate(change);
  return person ? `Waiting for ${person}?` : "Someone else's?";
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  list_id: 'List',
  tag_ids: 'Tags',
  important: 'Importance',
  urgent: 'Urgency',
  keywords: 'Keywords',
  research_hint: 'Research',
  due_date: 'Due date',
  due_time: 'Due time',
  start_date: 'Start date',
  start_time: 'Start time',
  duration_minutes: 'Duration',
  project_id: 'Project',
  parent_id: 'Subtask of',
  checklist: 'Checklist',
  board_status: 'Board',
  follow_up_on: 'Follow up on',
  repeat_rule: 'Repeat',
  repeat_from: 'Repeat from',
  reminders: 'Reminders',
  completed_at: 'Completed',
  deleted_at: 'Deleted',
  created: 'Created',
  keep: 'Keep',
  waiting_for: 'Waiting for',
  notes: 'Notes',
  merge: 'Same as',
};

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

/**
 * The text a notes change added at the end, when it only appended (a photo reading, S-14), or null.
 * Before and after then start with the same owner text, so "before → after" would look unchanged.
 */
export function appendedNotes(field: string, before: unknown, after: unknown): string | null {
  if (field !== 'notes' || typeof after !== 'string') return null;
  const old = typeof before === 'string' ? before : '';
  if (!old.trim() || after.length <= old.length || !after.startsWith(old)) return null;
  const added = after.slice(old.length).replace(/\s+/g, ' ').trim();
  if (!added) return null;
  return `added “${added.length > 80 ? `${added.slice(0, 80).trimEnd()}…` : added}”`;
}

/** A logged value as the owner reads it: list and tag names, not ids. */
export function describeValue(
  field: string,
  value: unknown,
  lists: { id: string; name: string }[],
  tags: { id: string; name: string }[],
): string {
  switch (field) {
    case 'list_id':
      return typeof value === 'string' ? (lists.find((l) => l.id === value)?.name ?? 'A deleted list') : 'Inbox';
    case 'tag_ids': {
      const names = (Array.isArray(value) ? value : [])
        .map((id) => tags.find((t) => t.id === id)?.name)
        .filter((n): n is string => n !== undefined);
      return names.length > 0 ? names.map((n) => `#${n}`).join(' ') : 'No tags';
    }
    case 'important':
      return value === true ? 'Important' : value === false ? 'Not important' : 'Not marked';
    case 'urgent':
      return value === true ? 'Urgent' : value === false ? 'Not urgent' : 'By due date';
    case 'keywords':
      return Array.isArray(value) && value.length > 0 ? value.join(', ') : 'None';
    case 'research_hint':
      return value === 'nearby' ? 'Places nearby' : value === 'products' ? 'Products to buy' : value === 'topic' ? 'Find out how' : 'Not suggested';
    case 'due_date':
    case 'start_date':
    case 'follow_up_on':
      return typeof value === 'string' ? dayLabel(value) : 'No date';
    case 'due_time':
    case 'start_time':
      return typeof value === 'string' ? value.slice(0, 5) : 'No time';
    case 'duration_minutes':
      return typeof value === 'number' ? `${value} min` : 'None';
    case 'completed_at':
      return value ? 'Done' : 'Open';
    case 'deleted_at':
      return value ? 'Deleted' : 'Not deleted';
    case 'checklist':
      return Array.isArray(value) ? `${value.length} item${value.length === 1 ? '' : 's'}` : 'None';
    case 'board_status':
      return value === 'doing' ? 'Doing' : 'To do';
    case 'parent_id':
      return typeof value === 'string' ? 'Another task' : 'None';
    case 'project_id':
      return typeof value === 'string' ? 'A project' : 'None';
    case 'created': {
      const title = typeof value === 'object' && value !== null ? (value as { title?: unknown }).title : null;
      return typeof title === 'string' ? `“${title}”` : 'Not there';
    }
    case 'waiting_for':
      return typeof value === 'string' ? value : 'No one';
    case 'notes': {
      // Notes can be long: the first 80 characters on one line (S-15).
      const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
      return text ? `“${text.length > 80 ? `${text.slice(0, 80).trimEnd()}…` : text}”` : 'No notes';
    }
    default:
      return typeof value === 'string' ? `“${value}”` : value == null ? 'None' : JSON.stringify(value);
  }
}

/** A task field's value as the server writes it (JSON), for comparing with logged values. */
export function taskValue(task: Task, field: string): unknown {
  const key = taskEntity.fieldToKey[field];
  return key === undefined ? undefined : ((task as Record<string, unknown>)[key] ?? null);
}

/** Whether two logged/current values are the same (JSON equality; null and undefined alike). */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Whether a task the AI created is still only the AI's: live, open, no field set by the owner
 * and no live subtasks. Once the owner has worked on it, undoing it would delete their work.
 */
export function untouchedByOwner(task: Task, hasLiveSubtasks: boolean): boolean {
  return !task.deletedAt && !task.completedAt && !hasLiveSubtasks && !Object.values(task.fieldSource).includes('owner');
}

/**
 * Whether a task an AI tool created (S-18) is still as the tool made it. A tool acts as the
 * owner, so its fields are the owner's: "untouched" means no field was edited after the capture
 * itself (every field it set is stamped with captured_at's stamp; the AI sort's are the AI's).
 */
export function untouchedSinceCreated(task: Task, hasLiveSubtasks: boolean): boolean {
  if (task.deletedAt || task.completedAt || hasLiveSubtasks) return false;
  const captured = Date.parse(task.fieldEditedAt.captured_at ?? task.capturedAt);
  return Object.entries(task.fieldSource).every(
    ([field, source]) => source !== 'owner' || !(Date.parse(task.fieldEditedAt[field] ?? '') > captured),
  );
}

/**
 * Whether an applied change can still be undone: active, and the field still shows the AI's
 * value. A task the AI created can be undone (deleted) while the owner has not worked on it
 * (`hasLiveSubtasks`: whether it has subtasks, which only the owner adds); one an AI tool
 * created, while no one has edited it since (S-18).
 */
export function canUndo(change: AiChange, task: Task | undefined, hasLiveSubtasks = false): boolean {
  if (isCreated(change)) {
    const untouched = change.clientId ? untouchedSinceCreated : untouchedByOwner;
    return change.kind === 'applied' && change.status === 'active' && task !== undefined && untouched(task, hasLiveSubtasks);
  }
  return (
    !isRollover(change) &&
    change.kind === 'applied' && change.status === 'active' && task !== undefined && sameValue(taskValue(task, change.field), change.after)
  );
}

/** Per field, the AI change whose value the task still shows (for an "AI · Undo" mark). */
export function aiFieldsOf(task: Task, changes: AiChange[]): Map<string, AiChange> {
  const byField = new Map<string, AiChange>();
  for (const c of changes) {
    if (c.rowId !== task.id || !canUndo(c, task)) continue;
    const seen = byField.get(c.field);
    if (!seen || Date.parse(c.createdAt) > Date.parse(seen.createdAt)) byField.set(c.field, c);
  }
  return byField;
}

/**
 * Whether a suggestion still fits its task: the field still shows the value it was made
 * against (review F2). The server closes stale ones too; this covers edits not yet synced.
 */
export function suggestionFresh(change: AiChange, task: Task | undefined, taskById?: (id: string) => Task | undefined): boolean {
  if (task === undefined || task.deletedAt) return false;
  // "Keep?" is about the task itself: open while it is live.
  if (change.field === KEEP_FIELD) return true;
  // "Same as …?" while both tasks are live and open (the other one may not be on this device).
  if (change.field === MERGE_FIELD) {
    const target = mergeTarget(change);
    const other = target ? taskById?.(target.into) : undefined;
    return target !== null && !task.completedAt && (other === undefined ? taskById === undefined : !other.deletedAt && !other.completedAt);
  }
  return sameValue(taskValue(task, change.field), change.before);
}

/** Open suggestions on live tasks whose field has not moved on since, newest first. */
export function pendingSuggestions(changes: AiChange[], tasks: Task[]): AiChange[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return changes
    .filter((c) => c.kind === 'suggested' && c.status === 'active' && suggestionFresh(c, byId.get(c.rowId), (id) => byId.get(id)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? -1 : 1));
}

/** Applied changes, newest first, grouped by AI run (batch). */
export function recentApplied(changes: AiChange[]): AiChange[][] {
  const applied = changes
    .filter((c) => c.kind === 'applied' && !isRollover(c))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? -1 : 1));
  const groups = new Map<string, AiChange[]>();
  for (const c of applied) {
    const key = c.batchId ?? c.id;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()];
}

/** One AI tool call (S-18): its changes across tasks, newest first. */
export type AgentBatch = { batchId: string; clientName: string; createdAt: string; changes: AiChange[]; taskIds: string[] };

/** Whether a group from `recentApplied` is one AI tool call (not the app's own AI). */
export function isAgentGroup(group: AiChange[]): boolean {
  return group.length > 0 && Boolean(group[0].clientId);
}

/** An AI tool call's group as the AI activity list shows it: who, when, and the tasks it touched. */
export function agentBatch(group: AiChange[]): AgentBatch {
  const taskIds = [...new Set(group.map((c) => c.rowId))];
  return {
    batchId: group[0].batchId ?? group[0].id,
    clientName: group[0].clientName ?? 'AI tool',
    createdAt: group[0].createdAt,
    changes: group,
    taskIds,
  };
}

/** "changed 14 tasks", "created 2 tasks", "deleted a task", … for a batch's heading. */
export function agentSummary(batch: AgentBatch): string {
  const kinds = new Set(batch.changes.map((c) => (isCreated(c) ? 'created' : c.field === 'deleted_at' ? 'deleted' : c.field === 'completed_at' ? 'completed' : 'changed')));
  const verb = kinds.size === 1 ? [...kinds][0] : 'changed';
  const n = batch.taskIds.length;
  return `${verb} ${n === 1 ? 'a task' : `${n} tasks`}`;
}

/**
 * The change ids an undo of `ids` covers: undoing a deleted task brings back the subtasks the
 * same call deleted with it (S-18), as Undo after a delete in the app does.
 */
export function withDeletedSubtasks(ids: string[], changes: AiChange[], tasks: Pick<Task, 'id' | 'parentId'>[]): string[] {
  const parentOf = new Map(tasks.map((t) => [t.id, t.parentId]));
  const out = new Set(ids);
  for (const id of ids) {
    const change = changes.find((c) => c.id === id);
    if (!change || change.field !== 'deleted_at' || change.batchId === null) continue;
    for (const c of changes) {
      if (c.batchId === change.batchId && c.field === 'deleted_at' && parentOf.get(c.rowId) === change.rowId) out.add(c.id);
    }
  }
  return [...out];
}

/**
 * The value accepting a suggestion writes: tags are added to the task's current tags (the AI's
 * additions, not its old snapshot of the whole set: review F2); other fields take the suggestion.
 */
export function acceptedValue(change: AiChange, task: Task): unknown {
  if (change.field !== 'tag_ids') return change.after;
  const before = new Set(Array.isArray(change.before) ? (change.before as string[]) : []);
  const added = (Array.isArray(change.after) ? (change.after as string[]) : []).filter((id) => !before.has(id));
  return [...new Set([...task.tagIds, ...added])];
}

/**
 * The line shown after an undo. Undo all (several changes) says how many were undone, and how
 * many were left because the owner changed them since: "Undid 12 · 2 changed since, left as they are".
 */
export function undoNote(requested: number, undone: number, changedSince: number): string | null {
  const left = changedSince === 1 ? '1 changed since, left as it is' : `${changedSince} changed since, left as they are`;
  if (requested > 1) return changedSince > 0 ? `Undid ${undone} · ${left}` : `Undid ${undone}`;
  if (changedSince === 0) return null;
  return 'This was changed since, so it was left as it is.';
}
