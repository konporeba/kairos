// The meeting-notes sweep for one owner (S-12), pure apart from its injected deps:
//   1. Wispr (when connected): search meetings by start time from the last checked point
//      (minus 4 hours, so meetings that started before it and ended after are seen), and
//      ledger each settled one that ended after the owner connected and is not saved yet:
//      a meeting_notes row is the saved capture, written before any AI step.
//      A meeting Wispr fails to return is held and retried; one still failing an hour after it
//      ended, in a run where other meetings came back, is saved without text (review F4).
//   2. Claim pending notes (Wispr or pasted, at most 5 a run), extract their action items and
//      import them as tasks; a failure is retried, and the third one adds a "go through" task.
//      A note with no text at all counts as a failure, so it too ends in that task (review F8).
//   3. Report the run for job_runs.
// "Settled": Wispr marked the notes finalized; without that flag, 20 minutes after the end; a
// meeting still not finalized 12 hours after it ended (or, with no end time, 12 hours after it
// started) is read as it is.
import { ProviderError } from '../_shared/jev.ts';
import { type WisprClient, type WisprMeeting, type WisprMeetingRef, WisprAuthExpired, WisprNotConnected } from '../_shared/wispr.ts';
import type { Attendee, ExtractedItem, ExtractInput, ExtractResult } from './extract.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Without Wispr's "finalized" flag, a meeting is read this long after it ended. */
export const SETTLE_MS = 20 * MINUTE_MS;
/** A meeting Wispr has not finalized this long after it ended is read anyway. */
export const GIVE_UP_WAITING_MS = 12 * HOUR_MS;
/** Search from this long before the last checked point (Wispr filters on start time). */
export const LOOKBACK_MS = 4 * HOUR_MS;
/** Notes extracted per run (each a Claude call), to stay inside the 150 s limit. */
export const EXTRACT_LIMIT = 5;
/** Meetings fetched and saved per run; the rest wait for the next run. */
export const LEDGER_LIMIT = 10;
const MAX_PAGES = 10;
/** No new Wispr or Claude work starts after this long into a run. */
export const BUDGET_MS = 110_000;
/** A meeting Wispr fails to return is retried until this long after it ended. */
export const FETCH_GRACE_MS = HOUR_MS;
/** Summary and notes are each cut to fit the table's 200 kB limit together. */
const MAX_TEXT_BYTES = 100_000;

export type Connection = {
  status: 'connected' | 'expired';
  connectedAt: string;
  checkedThrough: string | null;
  ownerName: string | null;
  failures: number;
};

export type NewNote = {
  wispr_meeting_id: string;
  shared: boolean;
  title: string;
  started_at: string;
  ended_at: string | null;
  attendees: Attendee[];
  summary: string;
  notes: string;
  share_link: string | null;
};

export type NoteRow = {
  id: string;
  origin: 'wispr' | 'paste';
  shared: boolean;
  title: string;
  started_at: string;
  attendees: Attendee[] | null;
  summary: string;
  notes: string;
};

/** One item as public.import_meeting_tasks takes it. */
export type ImportItem = {
  title: string;
  quote: string;
  owner: ExtractedItem['owner'];
  person: string | null;
  due_date: string | null;
  confidence: number;
};

export type SweepDeps = {
  now(): Date;
  connection(owner: string): Promise<Connection | null>;
  wispr(owner: string): Promise<WisprClient>;
  /** Which of these Wispr meeting ids are saved already. */
  ledgered(owner: string, ids: string[]): Promise<Set<string>>;
  /** Saves a meeting note (pending); a meeting saved already is left as it is. */
  ledger(owner: string, note: NewNote): Promise<void>;
  checked(owner: string, through: string, ownerName: string | null): Promise<void>;
  /** Records a failed Wispr check; returns the failures in a row. */
  checkFailed(owner: string, error: string): Promise<number>;
  claim(owner: string, limit: number, ids?: string[]): Promise<NoteRow[]>;
  knownPeople(owner: string): Promise<string[]>;
  timeZone(owner: string): Promise<string | undefined>;
  /** Names the owner set as theirs for meeting notes (Settings); none when not set. */
  ownerNames?(owner: string): Promise<string[]>;
  extract(input: ExtractInput): Promise<ExtractResult>;
  importTasks(owner: string, noteId: string, items: ImportItem[], model: string): Promise<number>;
  /** Records a failed read; true when the fallback task was created (third failure). */
  fail(owner: string, noteId: string, error: string): Promise<boolean>;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

/** Whether a meeting's notes are done (see the header). */
export function isSettled(ref: WisprMeetingRef, now: Date): boolean {
  if (ref.finalized === true) return true;
  const end = ms(ref.endedAt);
  // No end time: give up waiting 12 h after the start, so it cannot hold the search forever.
  if (Number.isNaN(end)) return now.getTime() - ms(ref.startedAt) >= GIVE_UP_WAITING_MS;
  return now.getTime() - end >= (ref.finalized === false ? GIVE_UP_WAITING_MS : SETTLE_MS);
}

/** The longest start of `text` that fits in `max` UTF-8 bytes. */
export function fitBytes(text: string, max: number): string {
  const enc = new TextEncoder();
  if (enc.encode(text).length <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (enc.encode(text.slice(0, mid)).length <= max) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

/** A day (YYYY-MM-DD) in a time zone (Warsaw when unknown or invalid). */
export function dayIn(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Europe/Warsaw' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(date);
  }
}

/** A Wispr meeting's text as stored: the summary, and the owner's notes with their to-dos. */
export function meetingTexts(meeting: Pick<WisprMeeting, 'summary' | 'notes' | 'todos'>): { summary: string; notes: string } {
  const todos = meeting.todos.length > 0 ? `\n\n### My to-dos\n${meeting.todos.map((t) => `- ${t}`).join('\n')}` : '';
  return {
    summary: fitBytes(meeting.summary, MAX_TEXT_BYTES),
    notes: fitBytes(`${meeting.notes}${todos}`.trim(), MAX_TEXT_BYTES),
  };
}

export type WisprResult =
  | { kind: 'read'; ledgered: number }
  | { kind: 'expired' }
  | { kind: 'not-connected' }
  | { kind: 'error'; error: string; failures: number };

/** A meeting as saved; with no `meeting` (Wispr would not return it), only what the search gave. */
function noteOf(ref: WisprMeetingRef, meeting: WisprMeeting | null, shared: boolean, attendees: Attendee[], now: Date): NewNote {
  return {
    wispr_meeting_id: ref.id,
    shared,
    title: (meeting?.title || ref.title || 'Meeting').trim().slice(0, 300) || 'Meeting',
    started_at: meeting?.startedAt ?? ref.startedAt ?? meeting?.endedAt ?? now.toISOString(),
    ended_at: meeting?.endedAt ?? ref.endedAt,
    attendees,
    ...(meeting ? meetingTexts(meeting) : { summary: '', notes: '' }),
    share_link: meeting?.shareLink ?? ref.shareLink,
  };
}

/** Step 1: find settled meetings and save each one once. */
export async function readWispr(deps: SweepDeps, owner: string, conn: Connection, startedAt: number): Promise<WisprResult> {
  const now = deps.now();
  const connectedAt = ms(conn.connectedAt);
  const base = Math.max(connectedAt, Number.isNaN(ms(conn.checkedThrough)) ? connectedAt : ms(conn.checkedThrough));
  const since = new Date(base - LOOKBACK_MS).toISOString();
  try {
    const wispr = await deps.wispr(owner);
    const refs: WisprMeetingRef[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await wispr.searchMeetings({ since, ...(cursor ? { cursor } : {}) });
      refs.push(...result.meetings);
      cursor = result.nextCursor;
      if (!cursor) break;
    }

    // Starts of meetings still to come back for: the next search must reach them.
    const holds: number[] = [];
    const ready: WisprMeetingRef[] = [];
    for (const ref of refs) {
      const settled = isSettled(ref, now);
      // A meeting given up on without an end time counts from its start.
      const end = ms(ref.endedAt ?? (ref.finalized === true || settled ? ref.startedAt : null));
      if (!Number.isNaN(end) && end < connectedAt) continue; // ended before connecting: never read
      if (!settled || Number.isNaN(end)) {
        holds.push(ms(ref.startedAt));
        continue;
      }
      ready.push(ref);
    }

    const saved = ready.length > 0 ? await deps.ledgered(owner, ready.map((r) => r.id)) : new Set<string>();
    const fresh = ready.filter((r) => !saved.has(r.id));
    let ownerName: string | null = null;
    let ledgered = 0;
    let fetchedAny = false;
    const failed: { ref: WisprMeetingRef; error: unknown }[] = [];
    for (const ref of fresh) {
      if (ledgered >= LEDGER_LIMIT || deps.now().getTime() - startedAt > BUDGET_MS) {
        holds.push(ms(ref.startedAt));
        continue;
      }
      let meeting: WisprMeeting;
      let attendees: Attendee[];
      let shared: boolean;
      try {
        meeting = await wispr.getMeeting(ref.id);
        shared = meeting.shared || ref.shared;
        attendees = meeting.attendees.map((name) => ({ name, relationship: 'unknown' }));
        if (!shared) {
          // Wispr lists participants for the owner's own meetings only.
          const participants = await wispr.participants(ref.id);
          if (participants.people.length > 0) attendees = participants.people;
          ownerName ??= participants.selfName;
        }
      } catch (error) {
        if (error instanceof WisprAuthExpired || error instanceof WisprNotConnected) throw error;
        // One meeting failing must not stop the rest (decided after the loop).
        failed.push({ ref, error });
        continue;
      }
      fetchedAny = true;
      await deps.ledger(owner, noteOf(ref, meeting, shared, attendees, now));
      ledgered++;
    }

    if (failed.length > 0 && !fetchedAny) throw failed[0].error; // Wispr itself is failing
    for (const { ref } of failed) {
      const end = ms(ref.endedAt ?? ref.startedAt);
      if (Number.isNaN(end) || now.getTime() - end < FETCH_GRACE_MS) {
        holds.push(ms(ref.startedAt));
        continue;
      }
      // Given up: saved without text, so its read fails and the "go through" task comes up.
      await deps.ledger(owner, noteOf(ref, null, ref.shared, [], now));
      ledgered++;
    }

    const starts = holds.filter((t) => !Number.isNaN(t));
    const through = new Date(Math.min(now.getTime(), ...starts)).toISOString();
    await deps.checked(owner, through, ownerName);
    return { kind: 'read', ledgered };
  } catch (error) {
    if (error instanceof WisprAuthExpired) return { kind: 'expired' };
    if (error instanceof WisprNotConnected) return { kind: 'not-connected' };
    const text = message(error);
    return { kind: 'error', error: text, failures: await deps.checkFailed(owner, text) };
  }
}

export type ProcessResult = { notes: number; tasks: number; fallbacks: string[]; failed: number };

/** Step 2: read and import claimed notes (all, or only `ids`). */
export async function processNotes(
  deps: SweepDeps,
  owner: string,
  opts: { limit: number; ids?: string[]; ownerName: string | null; startedAt: number },
): Promise<ProcessResult> {
  const result: ProcessResult = { notes: 0, tasks: 0, fallbacks: [], failed: 0 };
  const notes = await deps.claim(owner, opts.limit, opts.ids);
  if (notes.length === 0) return result;
  const [known, timeZone, ownerNames] = await Promise.all([deps.knownPeople(owner), deps.timeZone(owner), deps.ownerNames?.(owner) ?? []]);
  for (const note of notes) {
    // Out of time: the claim lapses after 3 minutes and the next run takes the note.
    if (deps.now().getTime() - opts.startedAt > BUDGET_MS) break;
    const attendees = (note.attendees ?? []).filter((a) => a && typeof a.name === 'string');
    try {
      if (!note.summary.trim() && !note.notes.trim()) throw new Error('No meeting text from Wispr');
      const { model, items } = await deps.extract({
        title: note.title,
        meetingDate: dayIn(note.started_at, timeZone),
        attendees,
        summary: note.summary,
        notes: note.notes,
        knownPeople: [...known, ...attendees.filter((a) => a.relationship !== 'self').map((a) => a.name)],
        ownerName: opts.ownerName,
        ownerNames,
        shared: note.shared,
      });
      result.tasks += await deps.importTasks(owner, note.id, items.map(importItem), model);
      result.notes++;
    } catch (error) {
      result.failed++;
      const text = error instanceof ProviderError ? error.message : message(error);
      if (await deps.fail(owner, note.id, text)) result.fallbacks.push(note.title);
    }
  }
  return result;
}

export function importItem(item: ExtractedItem): ImportItem {
  return {
    title: item.title,
    quote: item.quote,
    owner: item.owner,
    // 'other': the one person (a waiting task); 'unclear': the first named, as a suggestion.
    person: item.owner === 'me' ? null : (item.people[0] ?? null),
    due_date: item.dueDate,
    confidence: item.confidence,
  };
}

export type Run = { status: 'ok' | 'failed'; detail: string };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One owner's sweep, reported as a job_runs row. */
export async function sweepOwner(deps: SweepDeps, owner: string): Promise<Run> {
  const startedAt = deps.now().getTime();
  const conn = await deps.connection(owner);
  let wispr: WisprResult | null = null;
  if (conn?.status === 'connected') wispr = await readWispr(deps, owner, conn, startedAt);

  const processed = await processNotes(deps, owner, { limit: EXTRACT_LIMIT, ownerName: conn?.ownerName ?? null, startedAt });

  const failures: string[] = [];
  const notes: string[] = [];
  if (conn?.status === 'expired' || wispr?.kind === 'expired') failures.push('Wispr sign-in expired');
  if (!conn || wispr?.kind === 'not-connected') notes.push('not connected');
  if (wispr?.kind === 'error') {
    if (wispr.failures >= 2) failures.push(`Wispr unreachable: ${wispr.error}`);
    else notes.push(`Wispr check failed once, retrying: ${wispr.error}`);
  }
  if (processed.fallbacks.length > 0) {
    failures.push(`Couldn't read action items from ${processed.fallbacks.join(', ')}: added a task to go through them`);
  }
  notes.push(`${plural(processed.notes, 'meeting')}, ${plural(processed.tasks, 'task')}`);
  if (processed.failed > processed.fallbacks.length) notes.push(`${processed.failed - processed.fallbacks.length} to retry`);
  return {
    status: failures.length > 0 ? 'failed' : 'ok',
    detail: [...failures, ...notes].join('; ').slice(0, 500),
  };
}
