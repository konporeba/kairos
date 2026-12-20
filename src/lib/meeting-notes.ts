// Meeting notes (S-12, FR-004): meetings read from Wispr Flow, or pasted by the owner (phase 4),
// saved before the AI reads their action items. The server writes Wispr notes and every status
// column; the owner may write only a paste's title, start time and text (the server's
// sync.apply_meeting_note_change has the same rule). Not to be confused with `meeting` (busy
// time from calendar screenshots, src/lib/meetings.ts). The device keeps the last 90 days, plus
// any note not read yet, so the daily full fetch (and Free-plan egress) stays flat over time.
import type { Task } from '@/lib/tasks';
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';

export type MeetingNoteOrigin = 'wispr' | 'paste';
export type MeetingNoteStatus = 'pending' | 'done' | 'failed';

export type Attendee = { name: string; relationship: string | null };

export type MeetingNote = {
  id: string;
  origin: MeetingNoteOrigin;
  title: string;
  /** ISO. */
  startedAt: string;
  attendees: Attendee[];
  /** Wispr's summary, or the pasted text. Plain text: never rendered as HTML. */
  summary: string;
  /** The owner's own notes on a Wispr meeting. */
  notes: string;
  shareLink: string | null;
  status: MeetingNoteStatus;
  processedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

/** The fields the owner may send (server names). */
export type MeetingNoteFields = Partial<{
  origin: 'paste';
  title: string;
  started_at: string;
  summary: string;
}>;

/** The title a pasted note gets when none is typed (like the server). */
export const DEFAULT_NOTE_TITLE = 'Meeting notes';

const titleOf = (value: unknown) => {
  const title = typeof value === 'string' ? value.trim().slice(0, 300).trim() : '';
  return title === '' ? DEFAULT_NOTE_TITLE : title;
};
const statusOf = (value: unknown): MeetingNoteStatus => (value === 'done' || value === 'failed' ? value : 'pending');
const originOf = (value: unknown): MeetingNoteOrigin => (value === 'wispr' ? 'wispr' : 'paste');
const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

/** Attendees as stored, read leniently: names only, odd entries skipped. */
export function attendeesOf(value: unknown): Attendee[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null && typeof a.name === 'string' && a.name.trim() !== '')
    .map((a) => ({ name: (a.name as string).trim(), relationship: typeof a.relationship === 'string' ? a.relationship : null }));
}

/**
 * A share link the card may open: http(s) only, so a stored value can never run script or
 * open another app.
 */
export function safeLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export const meetingNoteEntity: EntityDef<MeetingNote> = {
  name: 'meeting_note',
  table: 'meeting_notes',
  columns:
    'id, origin, title, started_at, attendees, summary, notes, share_link, status, processed_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    origin: originOf(row.origin),
    title: titleOf(row.title),
    startedAt: row.started_at as string,
    attendees: attendeesOf(row.attendees),
    summary: textOf(row.summary),
    notes: textOf(row.notes),
    shareLink: safeLink(row.share_link),
    status: statusOf(row.status),
    processedAt: (row.processed_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { title: 'title', started_at: 'startedAt', summary: 'summary' },
  // A paste only (Wispr notes come from the server); like the server, it needs a start and text.
  create(id, fields) {
    const f = fields as MeetingNoteFields;
    if (f.origin !== undefined && f.origin !== 'paste') return null;
    if (typeof f.started_at !== 'string' || typeof f.summary !== 'string' || f.summary.trim() === '') return null;
    return {
      id,
      origin: 'paste',
      title: titleOf(f.title),
      startedAt: f.started_at,
      attendees: [],
      summary: f.summary,
      notes: '',
      shareLink: null,
      status: 'pending',
      processedAt: null,
    };
  },
  // Like the server: only a paste changes, blank text never wins, a blank title is the default.
  mayApply(note, field, change, fields) {
    if (note.origin !== 'paste' || change.source !== 'owner') return false;
    if (field === 'summary' && (typeof fields.summary !== 'string' || fields.summary.trim() === '')) return false;
    if (field === 'started_at' && typeof fields.started_at !== 'string') return false;
    const stamp = note.fieldEditedAt[field];
    return stamp === undefined || Date.parse(change.edited_at) > Date.parse(stamp);
  },
  normalise: (note) => {
    const title = titleOf(note.title);
    return title === note.title ? note : { ...note, title };
  },
  keep: (note, now) => note.status !== 'done' || note.startedAt.slice(0, 10) >= firstKeptNoteDay(now),
  fullFetchFilters: (now) => [`started_at.gte.${firstKeptNoteDay(now)},status.neq.done`],
};

/** Days back the device keeps meeting notes (review F7). */
export const KEPT_NOTE_DAYS = 90;

/** The first day (UTC, as the server compares) whose notes are kept. */
export function firstKeptNoteDay(now: Date): string {
  return new Date(now.getTime() - KEPT_NOTE_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** "Weekly sync · 20 Dec" (the year when not this one). */
export function noteLabel(note: Pick<MeetingNote, 'title' | 'startedAt'>, now: Date): string {
  return `${note.title} · ${noteDay(note, now)}`;
}

/** The meeting's day: "20 Dec", or "20 Dec 2025" in another year. */
export function noteDay(note: Pick<MeetingNote, 'startedAt'>, now: Date): string {
  const at = new Date(note.startedAt);
  if (Number.isNaN(at.getTime())) return '';
  const label = `${at.getDate()} ${MONTH_SHORT[at.getMonth()]}`;
  return at.getFullYear() === now.getFullYear() ? label : `${label} ${at.getFullYear()}`;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const NOTE_STATUS_LABEL: Record<MeetingNoteStatus, string> = {
  pending: 'Reading…',
  done: 'Done',
  failed: "Couldn't read",
};

/** Live tasks made from a note, open first, then by capture. */
export function tasksFromNote<T extends Task>(noteId: string, tasks: T[]): T[] {
  return tasks
    .filter((t) => t.meetingNoteId === noteId && !t.deletedAt)
    .sort((a, b) => Number(a.completedAt !== null) - Number(b.completedAt !== null) || a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
}

/** Notes, newest meeting first. */
export function notesByDate<T extends MeetingNote>(notes: T[]): T[] {
  return [...notes].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || a.id.localeCompare(b.id));
}

/** Text and title together stay under the server's 200 kB limit. */
export const MAX_NOTE_BYTES = 200 * 1024;

/** UTF-8 size of a pasted note. */
export function noteBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** When a pasted meeting happened: now for today, otherwise midday of that day (device time). */
export function pasteStartedAt(day: string, now: Date): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y, m - 1, d, 12, 0);
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  return (sameDay ? now : at).toISOString();
}

/** One item from "Re-read meeting" (the meeting-notes function's reply). */
export type RereadItem = {
  title: string;
  quote: string;
  owner: 'me' | 'other' | 'unclear';
  people: string[];
  dueDate: string | null;
  confidence: number;
  /** A live task from this meeting that this item already is (display only). */
  existingTaskId: string | null;
};

/** A Re-read reply, read leniently: odd items are dropped. */
export function rereadItemsOf(value: unknown): RereadItem[] {
  const items = (value as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((i): i is Record<string, unknown> => typeof i === 'object' && i !== null && typeof i.title === 'string' && i.title.trim() !== '')
    .map((i) => ({
      title: (i.title as string).trim().slice(0, 500),
      quote: typeof i.quote === 'string' ? i.quote : '',
      owner: i.owner === 'me' || i.owner === 'other' ? i.owner : 'unclear',
      people: Array.isArray(i.people) ? i.people.filter((p): p is string => typeof p === 'string' && p.trim() !== '') : [],
      dueDate: typeof i.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i.dueDate) ? i.dueDate : null,
      confidence: typeof i.confidence === 'number' ? i.confidence : 0,
      existingTaskId: typeof i.existingTaskId === 'string' ? i.existingTaskId : null,
    }));
}
