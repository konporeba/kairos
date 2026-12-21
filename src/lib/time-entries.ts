// Time entries (S-19, FR-016/FR-026): the time spent on tasks, from timer runs and answers to
// "how long did this take?". A running timer is a run with no end, so it survives closing the
// app and shows on every device. Rules mirror the server's sync.apply_time_entry_change: the
// owner only; a run's task, kind and start never change; only its end and minutes do.
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';

export type TimeEntryKind = 'timer' | 'answer';

export type TimeEntry = {
  id: string;
  taskId: string;
  kind: TimeEntryKind;
  /** Timer: when it started. Answer: when it was given. ISO. */
  startedAt: string;
  /** Timer only; null while running. */
  endedAt: string | null;
  /** Answer: the minutes given. Timer: the real time entered for a run over the cap. */
  minutes: number | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type TimeEntryFields = Partial<{
  task_id: string;
  kind: TimeEntryKind;
  started_at: string;
  ended_at: string | null;
  minutes: number | null;
}>;

/** A run counts for at most this long unless the owner enters the real time. */
export const TIMER_CAP_MINUTES = 240;
/** Days of entries the device keeps (enough for estimates and later reports). */
export const KEPT_ENTRY_DAYS = 365;
const MAX_MINUTES = 1440;

/** Minutes as the server keeps them: a whole number in 1..1440, else null. */
export function entryMinutes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.round(value);
  return n >= 1 && n <= MAX_MINUTES ? n : null;
}

/** The first day (UTC, as the server compares) whose entries are kept. */
export function firstKeptEntryDay(now: Date): string {
  return new Date(now.getTime() - KEPT_ENTRY_DAYS * 86_400_000).toISOString().slice(0, 10);
}

const isOpenTimer = (e: Pick<TimeEntry, 'kind' | 'endedAt'>) => e.kind === 'timer' && e.endedAt === null;

export const timeEntryEntity: EntityDef<TimeEntry> = {
  name: 'time_entry',
  table: 'time_entries',
  columns: 'id, task_id, kind, started_at, ended_at, minutes, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    taskId: row.task_id as string,
    kind: row.kind === 'answer' ? 'answer' : 'timer',
    startedAt: row.started_at as string,
    endedAt: (row.ended_at as string | null) ?? null,
    minutes: entryMinutes(row.minutes),
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { ended_at: 'endedAt', minutes: 'minutes' },
  create: (id, fields) => {
    const kind = fields.kind === 'timer' || fields.kind === 'answer' ? fields.kind : null;
    if (!kind || typeof fields.task_id !== 'string' || typeof fields.started_at !== 'string') return null;
    const minutes = entryMinutes(fields.minutes);
    if (kind === 'answer' && minutes === null) return null;
    return {
      id,
      taskId: fields.task_id,
      kind,
      startedAt: fields.started_at,
      endedAt: kind === 'timer' ? ((fields.ended_at as string | null | undefined) ?? null) : null,
      minutes,
    };
  },
  // Like the server: the owner only; an answer has no end and keeps valid minutes; a stopped
  // run never runs again.
  mayApply(entry, field, change, fields) {
    if (change.source !== 'owner') return false;
    if (field === 'ended_at' && (entry.kind === 'answer' || fields.ended_at === null)) return false;
    if (field === 'minutes' && entry.kind === 'answer' && entryMinutes(fields.minutes) === null) return false;
    const stamp = entry.fieldEditedAt[field];
    return stamp === undefined || Date.parse(change.edited_at) > Date.parse(stamp);
  },
  normalise: (entry) => {
    const minutes = entryMinutes(entry.minutes);
    // An end before the start becomes the start, as on the server.
    const endedAt =
      entry.endedAt !== null && Date.parse(entry.endedAt) < Date.parse(entry.startedAt) ? entry.startedAt : entry.endedAt;
    return minutes === entry.minutes && endedAt === entry.endedAt ? entry : { ...entry, minutes, endedAt };
  },
  keep: (entry, now) => isOpenTimer(entry) || entry.startedAt.slice(0, 10) >= firstKeptEntryDay(now),
  fullFetchFilters: (now) => [`started_at.gte.${firstKeptEntryDay(now)},and(kind.eq.timer,ended_at.is.null)`],
};

/** Minutes a run counts for: the entered real time, else its length capped at 4 hours; 0 while running. */
export function runMinutes(entry: Pick<TimeEntry, 'kind' | 'startedAt' | 'endedAt' | 'minutes'>): number {
  if (entry.kind !== 'timer' || entry.endedAt === null) return 0;
  if (entry.minutes !== null) return entry.minutes;
  const ms = Date.parse(entry.endedAt) - Date.parse(entry.startedAt);
  return Number.isFinite(ms) && ms > 0 ? Math.min(Math.round(ms / 60_000), TIMER_CAP_MINUTES) : 0;
}

/** Minutes a running timer has run so far (uncapped), at `now`. */
export function elapsedMinutes(entry: Pick<TimeEntry, 'startedAt'>, now: Date): number {
  const ms = now.getTime() - Date.parse(entry.startedAt);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 60_000) : 0;
}

/** Seconds a running timer has run so far, at `now` (0 if it starts later). */
export function elapsedSeconds(entry: Pick<TimeEntry, 'startedAt'>, now: Date): number {
  const ms = now.getTime() - Date.parse(entry.startedAt);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

/** Where a run stopped at `at` ends: `at`, or the 4-hour mark when it ran longer. */
export function cappedEnd(entry: Pick<TimeEntry, 'startedAt'>, at: string): string {
  const cap = Date.parse(entry.startedAt) + TIMER_CAP_MINUTES * 60_000;
  return Date.parse(at) > cap ? new Date(cap).toISOString() : at;
}

/** True when stopping this run now should first ask "keep 4 h or enter the real time?". */
export function isLongRun(entry: Pick<TimeEntry, 'startedAt'>, now: Date): boolean {
  return elapsedMinutes(entry, now) > TIMER_CAP_MINUTES;
}

/** A running clock: "0:05", "12:34", "1:02:03". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Short minutes: "<1m", "25m", "2h", "1h 25m". */
export function shortMinutes(minutes: number): string {
  const n = Math.max(0, Math.round(minutes));
  if (n === 0) return '<1m';
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * Minutes the owner typed: "45", "45m", "2h", "1.5h", "1h 30m", "1h30". Null when it is not a
 * time or not 1–1440 minutes.
 */
export function parseMinutes(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  let m = /^(\d{1,4}) ?(?:m|min|mins)?$/.exec(t);
  if (m) return entryMinutes(Number(m[1]));
  m = /^(\d{1,2}(?:[.,]\d+)?) ?h(?:ours?|rs?)?$/.exec(t);
  if (m) return entryMinutes(Number(m[1].replace(',', '.')) * 60);
  m = /^(\d{1,2}) ?h(?:ours?|rs?)? ?(\d{1,2}) ?(?:m|min|mins)?$/.exec(t);
  if (m && Number(m[2]) < 60) return entryMinutes(Number(m[1]) * 60 + Number(m[2]));
  return null;
}

/** The owner's running timer (the newest, if devices briefly disagree), or null. */
export function openTimer<T extends TimeEntry>(entries: T[]): T | null {
  let open: T | null = null;
  for (const e of entries) {
    if (isOpenTimer(e) && (!open || e.startedAt > open.startedAt)) open = e;
  }
  return open;
}

/** Minutes logged on a task by its stopped timer runs. */
export function timeSpent(taskId: string, entries: TimeEntry[]): number {
  return entries.reduce((sum, e) => (e.taskId === taskId ? sum + runMinutes(e) : sum), 0);
}

/** How long a task took: the newest answer, else its timer total, else null. */
export function actualMinutes(taskId: string, entries: TimeEntry[]): number | null {
  let answer: TimeEntry | null = null;
  for (const e of entries) {
    if (e.taskId === taskId && e.kind === 'answer' && e.minutes !== null && (!answer || e.startedAt > answer.startedAt)) answer = e;
  }
  if (answer) return answer.minutes;
  const spent = timeSpent(taskId, entries);
  return spent > 0 ? spent : null;
}
