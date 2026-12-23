// Client task model, the task entity for the sync engine, and pure selectors. The screens
// render the server rows with the device's pending changes (the outbox) applied on top, so
// offline and online look the same. No storage or network here: everything is unit-testable.
// Dates are device-local.
import { quadrantOf } from '@/lib/priority';
import { type RepeatFrom } from '@/lib/recurrence';
import { type Reminder, reminderSet } from '@/lib/reminders';
import { type Change, type EntityDef, overlay, type Pending, type ServerRow, type Source, wins } from '@/lib/sync-model';

/** The kinds of research the AI may suggest (S-28; mirrors ResearchKind in ai-api.ts). */
export type ResearchHint = 'nearby' | 'products' | 'topic';

/** A stored hint, or null when it isn't one of the kinds. */
export function researchHintOf(value: unknown): ResearchHint | null {
  return value === 'nearby' || value === 'products' || value === 'topic' ? value : null;
}

export type Task = {
  id: string;
  title: string;
  rawInput: string;
  /** YYYY-MM-DD, a calendar date with no time zone. */
  dueDate: string | null;
  /** HH:mm, only with a dueDate. */
  dueTime: string | null;
  /** The owner's importance mark; null = not marked (important only in an active project). */
  important: boolean | null;
  /** The owner's urgency override; null = automatic from the due date. */
  urgent: boolean | null;
  /** YYYY-MM-DD: when work on the task starts; from then on it shows on Today. */
  startDate: string | null;
  /** HH:mm, only with a startDate. */
  startTime: string | null;
  /** Expected effort in minutes, positive. */
  durationMinutes: number | null;
  /** The task's list; null, unknown or deleted = Inbox (see lists.ts). */
  listId: string | null;
  /** The task's tags, no duplicates; unknown or deleted ids are not shown (see tags.ts). */
  tagIds: string[];
  /** Parent task (one level); null, unknown or deleted = top-level (see `liveParent`). */
  parentId: string | null;
  checklist: ChecklistItem[];
  /** Keywords (mostly written by the AI): trimmed, unique ignoring case (see `textSet`). */
  keywords: string[];
  completedAt: string | null;
  deletedAt: string | null;
  /** Kanban column of an open task (S-08), set by the owner only; Done is `completedAt`. */
  boardStatus: BoardStatus;
  /** Reminders relative to the due date (S-10), owner only; none without a due date. */
  reminders: Reminder[];
  /** Repeat rule (S-10, src/lib/recurrence.ts stored form), owner only; null without a due date. */
  repeatRule: string | null;
  /** Next copy counted from the due date or from completion (plain rules only). */
  repeatFrom: RepeatFrom;
  /** The task this one was created from when that one was completed; set on create only. */
  repeatOf: string | null;
  /** Who the owner is waiting on (S-11), owner only; null = not waiting (see src/lib/waiting.ts). */
  waitingFor: string | null;
  /** YYYY-MM-DD: the next follow-up of a waiting task; null when not waiting. */
  followUpOn: string | null;
  /** Follow-ups made so far; kept when waiting ends. */
  followUpCount: number;
  /** YYYY-MM-DD: the day of the last follow-up; kept when waiting ends. */
  followedUpOn: string | null;
  /** The meeting note this task came from (S-12); null for other captures. */
  meetingNoteId: string | null;
  /** The words in the meeting notes it came from, at most 500 characters. Plain text. */
  sourceQuote: string | null;
  /** 'photo' for a photo capture (S-14), set on insert only; null for any other capture. */
  captureKind: 'photo' | null;
  /** The task's project (S-25), owner only; a subtask follows its parent's instead (see projects.ts). */
  projectId: string | null;
  /**
   * Minutes the task would have been planned for when it was completed (S-26), sent by the
   * owner's device with the completion; read only while `completedAt` is set.
   */
  completedEstimateMinutes: number | null;
  /** Where those minutes came from (see `estimateInForce` in day-plan.ts). */
  completedEstimateSource: EstimateSource | null;
  /**
   * When the owner last decided on this stuck task (S-21), owner only; the prompt returns only
   * after a later postponement (see `isStuck` in postponements.ts).
   */
  stuckDecidedAt: string | null;
  /** The AI's guess that this task needs research, and which kind (S-28); the owner may only clear it. */
  researchHint: ResearchHint | null;
  /** When the owner dismissed the research suggestion (S-28): it never comes back for this task. Owner only. */
  researchDismissedAt: string | null;
  /** The owner's notes (S-15): plain text, at most NOTES_MAX characters; '' when none. */
  notes: string;
  /** Derived for screens and planners by the sync engine; never stored or sent. */
  inActiveProject?: boolean;
  /** Time was logged on it (S-19; set by the server): kept a year after completion, for estimates. */
  hasTime?: boolean;
  /**
   * The task this one was merged into (S-16; set by the server's merge only, never sent). Such a
   * task is deleted, and the device keeps it so the kept task can name it as a source.
   */
  mergedInto?: string;
  /** Device time of capture (ISO). */
  capturedAt: string;
  /** Per field (server field names), the time of the edit that set it (ISO). */
  fieldEditedAt: Record<string, string>;
  /** Per field (server field names), who set it. */
  fieldSource: Record<string, Source>;
};

export type PendingTask = Pending<Task>;

export type BoardStatus = 'todo' | 'doing';

/** Where a planned length came from: the owner's, a learned estimate (S-19) or the 30-minute default. */
export type EstimateSource = 'owner' | 'learned' | 'default';

/** Like the server's sync.estimate_source: one of the three, else none. */
export function estimateSource(value: unknown): EstimateSource | null {
  return value === 'owner' || value === 'learned' || value === 'default' ? value : null;
}

/** Task field names as the server's apply_changes accepts them. */
export type TaskFields = Partial<{
  title: string;
  raw_input: string;
  due_date: string | null;
  due_time: string | null;
  important: boolean | null;
  urgent: boolean | null;
  start_date: string | null;
  start_time: string | null;
  duration_minutes: number | null;
  list_id: string | null;
  tag_ids: string[];
  parent_id: string | null;
  checklist: ChecklistItem[];
  keywords: string[];
  completed_at: string | null;
  deleted_at: string | null;
  captured_at: string;
  board_status: BoardStatus;
  reminders: Reminder[];
  repeat_rule: string | null;
  repeat_from: RepeatFrom;
  repeat_of: string | null;
  waiting_for: string | null;
  follow_up_on: string | null;
  follow_up_count: number;
  followed_up_on: string | null;
  meeting_note_id: string | null;
  source_quote: string | null;
  capture_kind: 'photo' | null;
  project_id: string | null;
  completed_estimate_minutes: number | null;
  completed_estimate_source: EstimateSource | null;
  stuck_decided_at: string | null;
  research_hint: ResearchHint | null;
  research_dismissed_at: string | null;
  notes: string;
}>;

export type TaskRow = {
  id: string;
  title: string;
  raw_input: string;
  due_date: string | null;
  due_time: string | null;
  important?: boolean | null;
  urgent?: boolean | null;
  start_date?: string | null;
  start_time?: string | null;
  duration_minutes?: number | null;
  list_id?: string | null;
  tag_ids?: string[] | null;
  parent_id?: string | null;
  checklist?: unknown;
  keywords?: string[] | null;
  completed_at: string | null;
  deleted_at: string | null;
  captured_at: string;
  board_status?: string | null;
  reminders?: unknown;
  repeat_rule?: string | null;
  repeat_from?: string | null;
  repeat_of?: string | null;
  waiting_for?: string | null;
  follow_up_on?: string | null;
  follow_up_count?: number | null;
  followed_up_on?: string | null;
  meeting_note_id?: string | null;
  source_quote?: string | null;
  capture_kind?: 'photo' | null;
  project_id?: string | null;
  completed_estimate_minutes?: number | null;
  completed_estimate_source?: string | null;
  stuck_decided_at?: string | null;
  research_hint?: string | null;
  research_dismissed_at?: string | null;
  notes?: string | null;
  has_time?: boolean | null;
  merged_into?: string | null;
  field_edited_at: Record<string, string> | null;
  field_source?: Record<string, Source> | null;
};

export function taskFromRow(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    rawInput: row.raw_input,
    dueDate: row.due_date,
    dueTime: hhmm(row.due_time), // Postgres sends HH:mm:ss
    important: row.important ?? null,
    urgent: row.urgent ?? null,
    startDate: row.start_date ?? null,
    startTime: hhmm(row.start_time ?? null),
    durationMinutes: row.duration_minutes ?? null,
    listId: row.list_id ?? null,
    tagIds: row.tag_ids ?? [],
    parentId: row.parent_id ?? null,
    checklist: checklistOf(row.checklist),
    keywords: row.keywords ?? [],
    completedAt: row.completed_at,
    deletedAt: row.deleted_at,
    capturedAt: row.captured_at,
    boardStatus: row.board_status === 'doing' ? 'doing' : 'todo',
    reminders: row.due_date ? reminderSet(row.reminders) : [],
    repeatRule: row.due_date ? (row.repeat_rule ?? null) : null,
    repeatFrom: row.repeat_from === 'completion' ? 'completion' : 'due',
    repeatOf: row.repeat_of ?? null,
    waitingFor: waitingName(row.waiting_for),
    followUpOn: waitingName(row.waiting_for) ? (row.follow_up_on ?? null) : null,
    followUpCount: followUpCount(row.follow_up_count) ?? 0,
    followedUpOn: row.followed_up_on ?? null,
    meetingNoteId: row.meeting_note_id ?? null,
    sourceQuote: sourceQuote(row.source_quote),
    captureKind: captureKindOf(row.capture_kind),
    projectId: row.project_id ?? null,
    completedEstimateMinutes: wholeMinutes(row.completed_estimate_minutes),
    completedEstimateSource: estimateSource(row.completed_estimate_source),
    stuckDecidedAt: row.stuck_decided_at ?? null,
    researchHint: researchHintOf(row.research_hint),
    researchDismissedAt: row.research_dismissed_at ?? null,
    notes: notesOf(row.notes),
    ...(row.has_time ? { hasTime: true } : {}),
    ...(typeof row.merged_into === 'string' ? { mergedInto: row.merged_into } : {}),
    fieldEditedAt: row.field_edited_at ?? {},
    fieldSource: row.field_source ?? {},
  };
}

/** One checklist item. The whole checklist is one field: the later edit wins for all of it. */
export type ChecklistItem = { id: string; text: string; done: boolean };

/** A checklist as stored on the server, read leniently: non-arrays are empty, odd items are skipped. */
export function checklistOf(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((i): i is Record<string, unknown> => typeof i === 'object' && i !== null && typeof i.id === 'string')
    .map((i) => ({ id: i.id as string, text: typeof i.text === 'string' ? i.text : '', done: i.done === true }));
}

/** The task's parent when it exists and is not deleted; otherwise the task shows as top-level. */
export function liveParent<T extends Task>(task: Pick<Task, 'parentId'>, byId: Map<string, T>): T | null {
  if (task.parentId == null) return null;
  const parent = byId.get(task.parentId);
  return parent && !parent.deletedAt ? parent : null;
}

/** Subtasks of a task that are not deleted, open first, then by capture. */
export function subtasksOf<T extends Task>(parentId: string, tasks: T[]): T[] {
  return tasks
    .filter((t) => t.parentId === parentId && t.id !== parentId && !t.deletedAt)
    .sort((a, b) => Number(a.completedAt !== null) - Number(b.completedAt !== null) || a.capturedAt.localeCompare(b.capturedAt));
}

/** Ids as a set: duplicates and empty values dropped, first-seen order kept; non-arrays are empty (as the server). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Like the server's sync.uuid_set: uuids only (lower case), each once, in first-seen order. */
export function idSet(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && UUID.test(id)).map((id) => id.toLowerCase()))];
}

/** Like the server's sync.text_set: trimmed strings, blanks dropped, unique ignoring case (first spelling), in order. */
export function textSet(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    const key = text.toLowerCase();
    if (text === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/** Like the server's sync.duration: whole positive minutes, else none. */
export function wholeMinutes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const minutes = Math.round(value);
  return minutes >= 1 && minutes <= 2147483647 ? minutes : null;
}

/** Two ISO stamps for the same instant (the server and the device may format them differently). */
function sameInstant(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && Date.parse(a) === Date.parse(b);
}

/** Like the server's sync.waiting_name: trimmed, cut to 80; blank or not text = not waiting. */
export function waitingName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().slice(0, 80).trim();
  return name === '' ? null : name;
}

/** Like the server's sync.source_quote: trimmed, cut to 500; blank or not text = none. */
/** How a task was captured (S-14): 'photo', or null for any other capture. */
export function captureKindOf(value: unknown): 'photo' | null {
  return value === 'photo' ? 'photo' : null;
}

export function sourceQuote(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const quote = value.trim().slice(0, 500).trim();
  return quote === '' ? null : quote;
}

/** The most characters notes may hold (the server's check on tasks.notes). */
export const NOTES_MAX = 20_000;

/** Notes as stored: text, '' for none (rows stored before S-15 have none). */
export function notesOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Like the server's sync.follow_up_count: a whole number from 0, else none. */
export function followUpCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999999 ? value : null;
}

function hhmm(time: string | null): string | null {
  return time ? time.slice(0, 5) : null;
}

const FIELD_TO_KEY = {
  title: 'title',
  raw_input: 'rawInput',
  due_date: 'dueDate',
  due_time: 'dueTime',
  important: 'important',
  urgent: 'urgent',
  start_date: 'startDate',
  start_time: 'startTime',
  duration_minutes: 'durationMinutes',
  list_id: 'listId',
  tag_ids: 'tagIds',
  parent_id: 'parentId',
  checklist: 'checklist',
  keywords: 'keywords',
  completed_at: 'completedAt',
  deleted_at: 'deletedAt',
  captured_at: 'capturedAt',
  board_status: 'boardStatus',
  reminders: 'reminders',
  repeat_rule: 'repeatRule',
  repeat_from: 'repeatFrom',
  repeat_of: 'repeatOf',
  waiting_for: 'waitingFor',
  follow_up_on: 'followUpOn',
  follow_up_count: 'followUpCount',
  followed_up_on: 'followedUpOn',
  meeting_note_id: 'meetingNoteId',
  source_quote: 'sourceQuote',
  capture_kind: 'captureKind',
  project_id: 'projectId',
  completed_estimate_minutes: 'completedEstimateMinutes',
  completed_estimate_source: 'completedEstimateSource',
  stuck_decided_at: 'stuckDecidedAt',
  research_hint: 'researchHint',
  research_dismissed_at: 'researchDismissedAt',
  notes: 'notes',
} as const satisfies Record<keyof TaskFields, keyof Task>;

const EMPTY_REMINDERS: Reminder[] = [];

const WAITING_FIELDS = new Set(['waiting_for', 'follow_up_on', 'follow_up_count', 'followed_up_on']);

const COMPLETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** Completed tasks with logged time stay on the device this long, as history for estimates (S-19). */
const TIMED_KEPT_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Open tasks, plus those completed or deleted in the last 7 days: what the screens show. The
 * device also keeps older completed tasks with logged time (`taskEntity.keep`), for estimates only.
 */
export function isCurrentTask(task: Pick<Task, 'completedAt' | 'deletedAt'>, now: Date): boolean {
  const recent = (iso: string | null) => iso === null || now.getTime() - Date.parse(iso) <= COMPLETED_KEPT_MS;
  return recent(task.completedAt) && recent(task.deletedAt);
}

/** Tasks as the sync engine sees them. Rules here match the server's sync.apply_task_change. */
export const taskEntity: EntityDef<Task> = {
  name: 'task',
  table: 'tasks',
  columns:
    'id, title, raw_input, due_date, due_time, important, urgent, start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist, keywords, ' +
    'completed_at, deleted_at, captured_at, board_status, reminders, repeat_rule, repeat_from, repeat_of, ' +
    'waiting_for, follow_up_on, follow_up_count, followed_up_on, meeting_note_id, source_quote, capture_kind, project_id, ' +
    'completed_estimate_minutes, completed_estimate_source, stuck_decided_at, research_hint, research_dismissed_at, notes, has_time, merged_into, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => taskFromRow(row as TaskRow),
  fieldToKey: FIELD_TO_KEY,
  create(id, fields) {
    const f = fields as TaskFields;
    if (f.title === undefined || f.raw_input === undefined || f.captured_at === undefined) return null;
    return {
      id,
      title: f.title,
      rawInput: f.raw_input,
      dueDate: f.due_date ?? null,
      dueTime: f.due_time ?? null,
      important: f.important ?? null,
      urgent: f.urgent ?? null,
      startDate: f.start_date ?? null,
      startTime: f.start_time ?? null,
      durationMinutes: f.duration_minutes ?? null,
      listId: f.list_id ?? null,
      tagIds: f.tag_ids ?? [],
      parentId: f.parent_id ?? null,
      checklist: f.checklist ?? [],
      keywords: f.keywords ?? [],
      completedAt: f.completed_at ?? null,
      deletedAt: f.deleted_at ?? null,
      capturedAt: f.captured_at,
      boardStatus: f.board_status ?? 'todo',
      reminders: f.due_date ? reminderSet(f.reminders) : [],
      repeatRule: f.due_date ? (f.repeat_rule ?? null) : null,
      repeatFrom: f.repeat_from === 'completion' ? 'completion' : 'due',
      repeatOf: f.repeat_of ?? null,
      waitingFor: waitingName(f.waiting_for),
      followUpOn: waitingName(f.waiting_for) ? (f.follow_up_on ?? null) : null,
      followUpCount: followUpCount(f.follow_up_count) ?? 0,
      followedUpOn: f.followed_up_on ?? null,
      meetingNoteId: f.meeting_note_id ?? null,
      sourceQuote: sourceQuote(f.source_quote),
      captureKind: captureKindOf(f.capture_kind),
      projectId: f.project_id ?? null,
      completedEstimateMinutes: wholeMinutes(f.completed_estimate_minutes),
      completedEstimateSource: estimateSource(f.completed_estimate_source),
      stuckDecidedAt: f.stuck_decided_at ?? null,
      researchHint: researchHintOf(f.research_hint),
      researchDismissedAt: f.research_dismissed_at ?? null,
      notes: notesOf(f.notes),
    };
  },
  // Like the server: the AI may correct a title still exactly as captured (and nothing else the
  // owner set); the AI never empties a date whose time the owner set (review finding F5).
  mayApply(task, field, change, fields) {
    // The board status is the owner's alone (S-08; the server refuses such an AI change).
    if (field === 'board_status' && change.source === 'ai') return false;
    // Reminders are the owner's alone too (S-10).
    if (field === 'reminders' && change.source === 'ai') return false;
    // Repeats too; and the link to the original is set on create only.
    if ((field === 'repeat_rule' || field === 'repeat_from') && change.source === 'ai') return false;
    if (field === 'repeat_of') return false;
    // How it was captured is set on create only (S-14).
    if (field === 'capture_kind') return false;
    // Waiting-for too (S-11).
    if (WAITING_FIELDS.has(field) && change.source === 'ai') return false;
    // So is the project (S-25).
    if (field === 'project_id' && change.source === 'ai') return false;
    // And the completion estimate (S-26).
    if ((field === 'completed_estimate_minutes' || field === 'completed_estimate_source') && change.source === 'ai') return false;
    // And the stuck decision (S-21).
    if (field === 'stuck_decided_at' && change.source === 'ai') return false;
    // S-28: the research hint is the AI's (the owner may only clear it, as Undo does); the
    // dismissal is the owner's alone.
    if (field === 'research_hint' && change.source === 'owner' && fields.research_hint != null) return false;
    if (field === 'research_dismissed_at' && change.source === 'ai') return false;
    const stamp = task.fieldEditedAt[field];
    const source = task.fieldSource[field];
    if (field === 'title' && change.source === 'ai' && source === 'owner' && sameInstant(stamp, task.fieldEditedAt.captured_at)) {
      return stamp === undefined || Date.parse(change.edited_at) > Date.parse(stamp);
    }
    // The owner beats a value the AI set, whatever the stamps (review F3), except the capture
    // itself re-sent: like the server (migration 20261219120000).
    const ownerOverAi =
      change.source === 'owner' &&
      source === 'ai' &&
      Date.parse(change.edited_at) > (task.fieldEditedAt.captured_at ? Date.parse(task.fieldEditedAt.captured_at) : -Infinity);
    if (!ownerOverAi && !wins(change.edited_at, change.source, stamp, source)) return false;
    if (change.source === 'ai' && fields[field] == null) {
      if (field === 'due_date' && task.dueTime !== null && task.fieldSource.due_time === 'owner') return false;
      if (field === 'start_date' && task.startTime !== null && task.fieldSource.start_time === 'owner') return false;
    }
    return true;
  },
  // Like the server: a time only exists with a date; a duration is whole positive minutes;
  // tags are a set of uuids;
  // a task is not its own parent; a checklist is an array.
  normalise(task) {
    const dueTime = task.dueDate == null ? null : task.dueTime;
    const startTime = task.startDate == null ? null : task.startTime;
    const durationMinutes = wholeMinutes(task.durationMinutes);
    const tagIds = idSet(task.tagIds);
    const keywords = textSet(task.keywords);
    const parentId = task.parentId == null || task.parentId === task.id ? null : task.parentId;
    const checklist = Array.isArray(task.checklist) ? task.checklist : [];
    // Tasks stored on a device before S-08 have no board status: they are To do.
    const boardStatus: BoardStatus = task.boardStatus === 'doing' ? 'doing' : 'todo';
    // Like the server: clean reminders, none without a due date (and none on rows stored
    // before S-10).
    const reminders = task.dueDate == null ? EMPTY_REMINDERS : reminderSet(task.reminders);
    const sameReminders =
      Array.isArray(task.reminders) &&
      reminders.length === task.reminders.length &&
      reminders.every((r, i) => JSON.stringify(r) === JSON.stringify(task.reminders[i]));
    // Like the server: no repeat without a due date; rows stored before S-10 have none.
    const repeatRule = task.dueDate == null ? null : (task.repeatRule ?? null);
    const repeatFrom: RepeatFrom = task.repeatFrom === 'completion' ? 'completion' : 'due';
    const repeatOf = task.repeatOf ?? null;
    // Like the server: a clean name; no follow-up when not waiting (rows stored before S-11
    // are not waiting). The server fills a waiting task's missing follow-up; the device always
    // sends one, so it is not invented here.
    const waitingFor = waitingName(task.waitingFor);
    const followUpOn = waitingFor === null ? null : (task.followUpOn ?? null);
    const count = followUpCount(task.followUpCount) ?? 0;
    const followedUpOn = task.followedUpOn ?? null;
    // Rows stored before S-12 have no meeting link.
    const meetingNoteId = task.meetingNoteId ?? null;
    const sourceQuote = task.sourceQuote ?? null;
    // Nor, before S-14, a capture kind.
    const captureKind = captureKindOf(task.captureKind);
    // Nor, before S-25, a project.
    const projectId = task.projectId ?? null;
    // Like the server: clean minutes and source; none on rows stored before S-26.
    const completedEstimateMinutes = wholeMinutes(task.completedEstimateMinutes);
    const completedEstimateSource = estimateSource(task.completedEstimateSource);
    // Rows stored before S-21 have no stuck decision.
    const stuckDecidedAt = task.stuckDecidedAt ?? null;
    // Nor, before S-28, a research hint or dismissal.
    const researchHint = researchHintOf(task.researchHint);
    const researchDismissedAt = task.researchDismissedAt ?? null;
    // Nor, before S-15, notes.
    const notes = notesOf(task.notes);
    return dueTime === task.dueTime &&
      startTime === task.startTime &&
      durationMinutes === task.durationMinutes &&
      tagIds.length === task.tagIds?.length &&
      tagIds.every((id, i) => id === task.tagIds[i]) &&
      parentId === task.parentId &&
      checklist === task.checklist &&
      keywords.length === task.keywords?.length &&
      keywords.every((k, i) => k === task.keywords[i]) &&
      boardStatus === task.boardStatus &&
      sameReminders &&
      repeatRule === task.repeatRule &&
      repeatFrom === task.repeatFrom &&
      repeatOf === task.repeatOf &&
      waitingFor === task.waitingFor &&
      followUpOn === task.followUpOn &&
      count === task.followUpCount &&
      followedUpOn === task.followedUpOn &&
      meetingNoteId === task.meetingNoteId &&
      sourceQuote === task.sourceQuote &&
      captureKind === task.captureKind &&
      projectId === task.projectId &&
      completedEstimateMinutes === task.completedEstimateMinutes &&
      completedEstimateSource === task.completedEstimateSource &&
      stuckDecidedAt === task.stuckDecidedAt &&
      researchHint === task.researchHint &&
      researchDismissedAt === task.researchDismissedAt &&
      notes === task.notes
      ? task
      : {
          ...task,
          dueTime,
          startTime,
          durationMinutes,
          tagIds,
          parentId,
          checklist,
          keywords,
          boardStatus,
          reminders: sameReminders ? task.reminders : reminders,
          repeatRule,
          repeatFrom,
          repeatOf,
          waitingFor,
          followUpOn,
          followUpCount: count,
          followedUpOn,
          meetingNoteId,
          sourceQuote,
          captureKind,
          projectId,
          completedEstimateMinutes,
          completedEstimateSource,
          stuckDecidedAt,
          researchHint,
          researchDismissedAt,
          notes,
        };
  },
  // Open tasks, plus those completed or deleted in the last 7 days (so an Undo still finds them),
  // plus completed tasks with logged time from the last year (history for estimates, S-19),
  // plus tasks merged into another (S-16): the kept task names them as its sources.
  keep(task, now) {
    if (isCurrentTask(task, now)) return true;
    if (task.mergedInto) return true;
    return (
      task.hasTime === true &&
      task.deletedAt === null &&
      task.completedAt !== null &&
      now.getTime() - Date.parse(task.completedAt) <= TIMED_KEPT_MS
    );
  },
  fullFetchFilters(now) {
    const since = new Date(now.getTime() - COMPLETED_KEPT_MS).toISOString();
    const timedSince = new Date(now.getTime() - TIMED_KEPT_MS).toISOString();
    return [
      `deleted_at.is.null,deleted_at.gte.${since},merged_into.not.is.null`,
      `completed_at.is.null,completed_at.gte.${since},and(has_time.is.true,completed_at.gte.${timedSince})`,
    ];
  },
};

/** Tasks with the queued changes applied (see `overlay`). */
export function applyChanges(tasks: Task[], outbox: Change[]): PendingTask[] {
  return overlay(taskEntity, tasks, outbox);
}

/** YYYY-MM-DD of a moment in the device's time zone. */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function dayOf(iso: string | null): string | null {
  return iso ? localDay(new Date(iso)) : null;
}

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

/** Whether a task is on Today because its start date has arrived (not because of its due date). */
export function startedToday(task: Task, now: Date): boolean {
  const today = localDay(now);
  return task.startDate != null && task.startDate <= today && !(task.dueDate != null && task.dueDate <= today);
}

/**
 * Today: due today or overdue, started (start date today or earlier), plus undated tasks
 * captured today; open ones and those completed today. Quadrant 1→4, then overdue first,
 * timed before untimed, capture order; completed-today last. Open waiting tasks (S-11) are left
 * out: they are not the owner's work.
 */
export function todayTasks<T extends Task>(tasks: T[], now: Date): T[] {
  const today = localDay(now);
  const picked = tasks.filter((t) => {
    if (t.deletedAt) return false;
    if (t.completedAt && dayOf(t.completedAt) !== today) return false;
    // A waiting task is someone else's work (S-11): Today shows it only as a follow-up.
    if (!t.completedAt && t.waitingFor !== null) return false;
    if (t.startDate != null && t.startDate <= today) return true;
    if (t.dueDate != null) return t.dueDate <= today;
    return t.startDate == null && dayOf(t.capturedAt) === today;
  });
  const quadrant = byQuadrant(picked, now);
  return picked.sort(
    (a, b) =>
      Number(a.completedAt !== null) - Number(b.completedAt !== null) ||
      quadrant(a) - quadrant(b) ||
      cmp(a.dueDate ?? today, b.dueDate ?? today) ||
      cmpNullsLast(a.dueTime ?? a.startTime, b.dueTime ?? b.startTime) ||
      cmpTime(a.capturedAt, b.capturedAt) ||
      cmp(a.id, b.id),
  );
}

/** Quadrant per task, computed once per sort. */
function byQuadrant(tasks: Task[], now: Date): (t: Task) => number {
  const q = new Map(tasks.map((t) => [t.id, quadrantOf(t, now).quadrant]));
  return (t) => q.get(t.id) ?? 4;
}

/**
 * List: every open task by due date (undated last), then quadrant, then newest capture;
 * and, separately, tasks completed in the last 7 days, most recent first.
 */
export function listTasks<T extends Task>(tasks: T[], now: Date): { open: T[]; completed: T[] } {
  const live = tasks.filter((t) => !t.deletedAt);
  const openTasks = live.filter((t) => !t.completedAt);
  const quadrant = byQuadrant(openTasks, now);
  const open = openTasks
    .sort(
      (a, b) =>
        cmpNullsLast(a.dueDate, b.dueDate) ||
        quadrant(a) - quadrant(b) ||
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

/** "Today 15:00", "Tomorrow", "Fri 19 Dec", "Tue 5 Jan 2027". */
export function formatDay(date: string, time: string | null, now: Date): string {
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(y, m - 1, d);
  const shift = (days: number) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  let label: string;
  if (date === localDay(now)) label = 'Today';
  else if (date === shift(1)) label = 'Tomorrow';
  else if (date === shift(-1)) label = 'Yesterday';
  else {
    label = `${DAY_SHORT[day.getDay()]} ${d} ${MONTH_SHORT[m - 1]}`;
    if (y !== now.getFullYear()) label += ` ${y}`;
  }
  return time ? `${label} ${time}` : label;
}

/** The due date as a label; overdue when an open task's date is past. */
export function formatDue(task: Task, now: Date): { label: string; overdue: boolean } | null {
  if (!task.dueDate) return null;
  return { label: formatDay(task.dueDate, task.dueTime, now), overdue: !task.completedAt && task.dueDate < localDay(now) };
}

/** "45 min", "1 h", "1 h 30 min". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
