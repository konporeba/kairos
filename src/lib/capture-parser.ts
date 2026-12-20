// On-device parser for one-line captures: understands due dates, times, `!` priority marks,
// `~list` (an existing list) and `#tag` (an existing tag, or a new one), names matched ignoring
// case, spaces and hyphens, written in plain English, removes those words from the title, and reports them as tokens so the UI
// can show them as chips and let the owner dismiss a kind (keeping those words as typed).
// Pure and synchronous: capture never waits on the network. All dates are device-local.
// S-10: also repeats ("every monday", "monthly") and reminders ("remind 15m", "remind 9am"), as
// the owner's own values; the AI never sets them.
// S-11: also who the task waits on ("waiting for Anna", "waiting on Anna Kowalska", "Anna owes
// me") with an optional "follow up in 2 days" / "follow up fri"; a name must be capitalised, so
// "waiting for approval" stays a title. The owner's own values too.
import { describeRepeat, firstOnOrAfter, formatRepeat, type RepeatDraft, WEEKDAYS as WORK_DAYS } from '@/lib/recurrence';
import { DEFAULT_REMINDER_TIME, type Reminder, reminderLabel, reminderSet } from '@/lib/reminders';

export type TokenKind = 'date' | 'time' | 'priority' | 'list' | 'tag' | 'repeat' | 'reminder' | 'waiting';
/** What to keep as typed: a whole kind, or one `#word` (`tag:<word>`, compared like tag names). */
export type Ignore = TokenKind | `tag:${string}`;

/** A list a `~word` may name. */
export type ListRef = { id: string; name: string; deletedAt: string | null };
/** Strength of a `!` mark: ! / !1 / !low = 1, !! / !2 / !med = 2, !!! / !3 / !high = 3. */
type Priority = 0 | 1 | 2 | 3;

export type CaptureToken = {
  kind: TokenKind;
  start: number;
  end: number;
  text: string;
  label: string;
};

export type ParsedCapture = {
  title: string;
  rawInput: string;
  /** YYYY-MM-DD in device-local time. */
  dueDate: string | null;
  /** HH:mm, 24-hour. */
  dueTime: string | null;
  /** From a `!` mark: !!! = important + urgent, !! = important, ! = not important; null = not marked. */
  important: boolean | null;
  urgent: boolean | null;
  /** The list a `~word` named; null when none (an unmatched `~word` stays in the title). */
  listId: string | null;
  /** Tags written as `#word`, once each, in order: an existing tag's id, or null for a new tag. */
  tags: { id: string | null; name: string }[];
  /** A repeat written in the text, in the stored form anchored on the due date; null when none. */
  repeatRule: string | null;
  /** Reminders written in the text (none without a due date: their words stay in the title). */
  reminders: Reminder[];
  /** Who the task waits on (S-11); null when none. */
  waitingFor: string | null;
  /** "follow up …" written with a person (YYYY-MM-DD); null when none (the default applies). */
  followUpOn: string | null;
  tokens: CaptureToken[];
};

type LocalDate = { y: number; m: number; d: number }; // m is 0-based
type Value =
  | { kind: 'date'; date: LocalDate }
  | { kind: 'time'; h: number; min: number }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'list'; listId: string; name: string }
  | { kind: 'tag'; tagId: string | null; name: string }
  /** `bare`: written as one adverb ("monthly"), which repeats only at the end of the line. */
  | { kind: 'repeat'; draft: RepeatDraft; bare?: boolean }
  /** `minutes` before the due time, or `at` a time on the day. */
  | { kind: 'reminder'; minutes?: number; at?: string }
  /** S-11: the person (`name`), or a follow-up date (`followUp`). */
  | { kind: 'waiting'; name?: string; followUp?: LocalDate };
type Candidate = { start: number; end: number; value: Value };

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};
const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PRIORITY_LABEL = ['', 'Not important', 'Important', 'Important · Urgent'] as const;

const WEEKDAY_RE = Object.keys(WEEKDAYS).sort((a, b) => b.length - a.length).join('|');
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const DAY_RE = '(\\d{1,2})(?:st|nd|rd|th)?';

// Whole-word boundaries without lookbehind: the leading group is consumed and skipped.
// `~` / `#`: a word after it belongs to a `~list` or `#tag` token, never a date.
const PRE = '(^|[^\\p{L}\\p{N}_!~#])';
const POST = '(?![\\p{L}\\p{N}_])';

type Rule = { re: RegExp; build: (m: RegExpMatchArray, today: LocalDate, now: Date) => Value | null };

function rule(body: string, build: Rule['build'], post = POST): Rule {
  return { re: new RegExp(`${PRE}(${body})${post}`, 'giu'), build };
}

/** ISO weekday (1 = Monday) of a written weekday name. */
function isoOf(name: string): number {
  return WEEKDAYS[name.toLowerCase()] || 7;
}

const UNIT_FREQ: Record<string, RepeatDraft['freq']> = { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' };

function unitFreq(word: string): RepeatDraft['freq'] {
  return UNIT_FREQ[word.toLowerCase().replace(/s$/, '')];
}

function repeatValue(draft: RepeatDraft, bare = false): Value {
  return bare ? { kind: 'repeat', draft, bare } : { kind: 'repeat', draft };
}

/** "daily", "weekly"… alone: "pay rent monthly" repeats, "monthly report" is a title. */
function bareRepeat(m: RegExpMatchArray, draft: RepeatDraft): Value {
  return repeatValue(draft, !/^every\s/iu.test(m[2]));
}

const REMIND = 'remind(?:\\s+me)?\\s+';

const RULES: Rule[] = [
  // Repeats (before dates: "every monday" is a repeat, not just next Monday)
  rule('every\\s+day|daily', (m) => bareRepeat(m, { freq: 'daily', interval: 1 })),
  rule('every\\s+weekday', () => repeatValue({ freq: 'weekly', interval: 1, byDay: [...WORK_DAYS] })),
  rule(`every\\s+(?:${WEEKDAY_RE})(?:\\s*(?:,|and|&)\\s*(?:${WEEKDAY_RE}))*`, (m) => {
    const names = m[2].slice('every'.length).split(/\s*(?:,|and|&)\s*|\s+/u).filter(Boolean);
    const byDay = [...new Set(names.map(isoOf))].sort((a, b) => a - b);
    return repeatValue({ freq: 'weekly', interval: 1, byDay });
  }),
  rule('weekly|every\\s+week', (m) => bareRepeat(m, { freq: 'weekly', interval: 1 })),
  rule('monthly|every\\s+month', (m) => bareRepeat(m, { freq: 'monthly', interval: 1 })),
  rule('yearly|annually|every\\s+year', (m) => bareRepeat(m, { freq: 'yearly', interval: 1 })),
  rule('every\\s+other\\s+(day|week|month|year)', (m) => repeatValue({ freq: unitFreq(m[3]), interval: 2 })),
  rule('every\\s+(\\d{1,3})\\s+(days?|weeks?|months?|years?)', (m) => {
    const n = Number(m[3]);
    return n >= 1 && n <= 365 ? repeatValue({ freq: unitFreq(m[4]), interval: n }) : null;
  }),
  // Reminders: before the due time, or at a time on the day
  rule(`${REMIND}(5|15|30)\\s?m(?:in(?:utes?)?)?(?:\\s+before)?`, (m) => ({ kind: 'reminder', minutes: Number(m[3]) })),
  rule(`${REMIND}1\\s?h(?:our)?(?:\\s+before)?`, () => ({ kind: 'reminder', minutes: 60 })),
  rule(`${REMIND}1\\s?d(?:ay)?(?:\\s+before)?`, () => ({ kind: 'reminder', minutes: 1440 })),
  rule(`${REMIND}(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s?(am|pm)`, (m) => {
    const h = Number(m[3]);
    const min = m[4] ? Number(m[4]) : 0;
    if (h < 1 || h > 12 || min > 59) return null;
    return { kind: 'reminder', at: `${pad((h % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0))}:${pad(min)}` };
  }),
  rule(`${REMIND}(?:at\\s+)?(\\d{1,2}):(\\d{2})`, (m) => {
    const h = Number(m[3]);
    const min = Number(m[4]);
    return h <= 23 && min <= 59 ? { kind: 'reminder', at: `${pad(h)}:${pad(min)}` } : null;
  }),
  // Dates
  rule('today|tod', (_m, t) => dateValue(t)),
  rule('tomorrow|tmrw|tmr', (_m, t) => dateValue(addDays(t, 1))),
  rule('next\\s+week', (_m, t) => dateValue(addDays(t, 8 - isoWeekday(t)))),
  rule(`next\\s+(${WEEKDAY_RE})`, (m, t) => dateValue(addDays(nextWeekday(t, m[3]), 7))),
  rule(`(${WEEKDAY_RE})`, (m, t) => dateValue(nextWeekday(t, m[3]))),
  rule('in\\s+(\\d{1,3})\\s+(days?|weeks?)', (m, t) => {
    const n = Number(m[3]);
    return dateValue(addDays(t, m[4].toLowerCase().startsWith('week') ? n * 7 : n));
  }),
  rule(`${DAY_RE}\\s+(${MONTH_RE})(?:\\s+(\\d{4}))?`, (m, t) =>
    calendarDate(t, Number(m[3]), MONTHS[m[4].toLowerCase()], m[5])),
  rule(`(${MONTH_RE})\\s+${DAY_RE}(?:\\s+(\\d{4}))?`, (m, t) =>
    calendarDate(t, Number(m[4]), MONTHS[m[3].toLowerCase()], m[5])),
  rule('(\\d{1,2})[/.](\\d{1,2})(?:[/.](\\d{4}))?', (m, t) =>
    calendarDate(t, Number(m[3]), Number(m[4]) - 1, m[5]), '(?![\\p{L}\\p{N}_]|[/.:]\\d)'),
  // Times
  rule('(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s?(am|pm)', (m) => {
    const h = Number(m[3]);
    const min = m[4] ? Number(m[4]) : 0;
    if (h < 1 || h > 12 || min > 59) return null;
    const pm = m[5].toLowerCase() === 'pm';
    return { kind: 'time', h: (h % 12) + (pm ? 12 : 0), min };
  }),
  rule('(?:at\\s+)?(\\d{1,2}):(\\d{2})', (m) => timeValue(Number(m[3]), Number(m[4]))),
  rule('at\\s+(\\d{1,2})', (m) => timeValue(Number(m[3]), 0), '(?![\\p{L}\\p{N}_]|[:./]\\d)'),
  // Priority
  rule('!{1,3}', (m) => ({ kind: 'priority', priority: m[2].length as Priority }), '(?![\\p{L}\\p{N}_!])'),
  rule('!([123])', (m) => ({ kind: 'priority', priority: Number(m[3]) as Priority })),
  rule('!(low|medium|med|high)', (m) => {
    const word = m[3].toLowerCase();
    return { kind: 'priority', priority: word === 'low' ? 1 : word === 'high' ? 3 : 2 };
  }),
];

// S-11. Case-sensitive on purpose: a name starts with a capital and goes on in lowercase
// ("waiting for Anna"), so "waiting for approval" and "waiting for IT ticket" stay titles. A day
// or month is never a name ("waiting for Monday notes"); a second capitalised word is a surname
// unless it is one ("waiting for Anna Friday" is Anna, due Friday). "Anna's" is not a name here.
// "Waiting" with a capital only starts a phrase at the start of the line or after punctuation
// ("Read Waiting for Godot" is a title), and "<Name> owes me" only at the start of the line
// ("Remind John owes me 50 zl" is a title).
const NAME = '\\p{Lu}\\p{Ll}[\\p{Ll}\\p{Lu}-]*';
const NAME_END = "(?![\\p{L}\\p{N}_'’])";
const WAITING_RE = new RegExp(`(^|[^\\p{L}\\p{N}_])((?:[Ww]aiting|WAITING)\\s+(?:for|on|FOR|ON)\\s+(${NAME}(?:\\s+${NAME})?)${NAME_END})`, 'gu');
const OWES_RE = new RegExp(`(^\\s*)((${NAME})\\s+owes\\s+me)(?![\\p{L}\\p{N}_])`, 'gu');
const DATE_WORDS = new Set([...Object.keys(WEEKDAYS), ...Object.keys(MONTHS), 'today', 'tomorrow']);
const FOLLOW_RE = new RegExp(
  `(^|[^\\p{L}\\p{N}_])(follow[\\s-]?up\\s+(in\\s+\\d{1,3}\\s+(?:days?|weeks?)|today|tomorrow|tmrw|next\\s+week|next\\s+(?:${WEEKDAY_RE})|(?:${WEEKDAY_RE})|${DAY_RE}\\s+(?:${MONTH_RE})|(?:${MONTH_RE})\\s+${DAY_RE}))(?![\\p{L}\\p{N}_])`,
  'giu',
);

/** The person in a "waiting for" match: one or two words, a day or month never a surname. */
function personOf(words: string): string {
  const [first, second] = words.split(/\s+/u);
  return second && !DATE_WORDS.has(second.toLowerCase()) ? `${first} ${second}` : first;
}

// `~word` / `#word`: letters, digits, `_` and `-`, after a word boundary. A tag needs a letter
// or `_`, so "#1" or "#2024" stays in the title.
const LIST_RE = /(^|[^\p{L}\p{N}_~#])~([\p{L}\p{N}_-]+)/gu;
const TAG_RE = /(^|[^\p{L}\p{N}_~#])#([\p{L}\p{N}_-]*[\p{L}_][\p{L}\p{N}_-]*)/gu;

function listKey(name: string): string {
  return name.toLowerCase().replace(/[\s\-_]+/g, '');
}

export function parseCapture(
  text: string,
  now: Date,
  ignored: Ignore[] = [],
  lists: ListRef[] = [],
  tags: ListRef[] = [],
): ParsedCapture {
  const today: LocalDate = { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };

  const candidates: Candidate[] = [];
  for (const { re, build } of RULES) {
    for (const m of text.matchAll(re)) {
      const value = build(m, today, now);
      if (!value || ignored.includes(value.kind)) continue;
      const start = (m.index ?? 0) + m[1].length;
      candidates.push({ start, end: start + m[2].length, value });
    }
  }
  if (!ignored.includes('list') && lists.length > 0) {
    for (const m of text.matchAll(LIST_RE)) {
      const wanted = listKey(m[2]);
      const list = lists
        .filter((l) => l.deletedAt === null && listKey(l.name) === wanted)
        .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))[0];
      if (!list) continue;
      const start = (m.index ?? 0) + m[1].length;
      candidates.push({ start, end: start + 1 + m[2].length, value: { kind: 'list', listId: list.id, name: list.name } });
    }
  }
  if (!ignored.includes('tag')) {
    for (const m of text.matchAll(TAG_RE)) {
      const wanted = listKey(m[2]);
      if (!wanted || ignored.some((i) => i.startsWith('tag:') && listKey(i.slice(4)) === wanted)) continue;
      const tag = tags
        .filter((t) => t.deletedAt === null && listKey(t.name) === wanted)
        .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))[0];
      const start = (m.index ?? 0) + m[1].length;
      candidates.push({
        start,
        end: start + 1 + m[2].length,
        value: { kind: 'tag', tagId: tag?.id ?? null, name: tag?.name ?? m[2] },
      });
    }
  }
  if (!ignored.includes('waiting')) {
    for (const m of text.matchAll(WAITING_RE)) {
      const name = personOf(m[3]);
      const start = (m.index ?? 0) + m[1].length;
      if (DATE_WORDS.has(name.split(/\s+/u)[0].toLowerCase())) continue;
      if (m[2][0] === 'W' && !/(^|[.,;:!?()\u2013\u2014-])\s*$/u.test(text.slice(0, start))) continue;
      // Only as far as the name: a day after it stays a date.
      const end = start + m[2].indexOf(m[3]) + name.length;
      candidates.push({ start, end, value: { kind: 'waiting', name } });
    }
    for (const m of text.matchAll(OWES_RE)) {
      if (DATE_WORDS.has(m[3].toLowerCase())) continue;
      const start = (m.index ?? 0) + m[1].length;
      candidates.push({ start, end: start + m[2].length, value: { kind: 'waiting', name: m[3] } });
    }
    // A follow-up counts only with a person; without one its words read as before (a date).
    const hasPerson = candidates.some((c) => c.value.kind === 'waiting' && c.value.name);
    for (const m of hasPerson ? text.matchAll(FOLLOW_RE) : []) {
      const when = parseCapture(m[3], now, ['time', 'priority', 'list', 'tag', 'repeat', 'reminder', 'waiting']).dueDate;
      if (!when) continue;
      const start = (m.index ?? 0) + m[1].length;
      candidates.push({ start, end: start + m[2].length, value: { kind: 'waiting', followUp: parseIso(when) } });
    }
  }
  // Earliest first; at the same start the longer match ("3:30pm" over "3:30").
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);

  const accepted: Candidate[] = [];
  for (const c of candidates) {
    // One of each kind, except tags and reminders: a capture can carry several.
    const many = c.value.kind === 'tag' || c.value.kind === 'reminder';
    if (!many && accepted.some((a) => a.value.kind === c.value.kind && sameWaitingPart(a.value, c.value))) continue;
    if (accepted.some((a) => c.start < a.end && a.start < c.end)) continue;
    accepted.push(c);
  }
  accepted.sort((a, b) => a.start - b.start);
  // A bare repeat adverb counts only when nothing but understood words follows it.
  const bare = accepted.find((c) => c.value.kind === 'repeat' && c.value.bare);
  if (bare) {
    let rest = '';
    let cursor = bare.end;
    for (const c of accepted) {
      if (c.start < bare.end) continue;
      rest += text.slice(cursor, c.start);
      cursor = c.end;
    }
    rest += text.slice(cursor);
    if (rest.trim() !== '') accepted.splice(accepted.indexOf(bare), 1);
  }

  let date: LocalDate | null = null;
  let time: { h: number; min: number } | null = null;
  let priority: Priority = 0;
  let listId: string | null = null;
  let repeat: RepeatDraft | null = null;
  const parsedTags: { id: string | null; name: string }[] = [];
  const seenTags = new Set<string>();
  for (const { value } of accepted) {
    if (value.kind === 'date') date = value.date;
    else if (value.kind === 'time') time = value;
    else if (value.kind === 'list') listId = value.listId;
    else if (value.kind === 'repeat') repeat = value.draft;
    else if (value.kind === 'reminder' || value.kind === 'waiting') continue;
    else if (value.kind === 'tag') {
      const key = value.tagId ?? `new:${listKey(value.name)}`;
      if (seenTags.has(key)) continue;
      seenTags.add(key);
      parsedTags.push({ id: value.tagId, name: value.name });
    } else priority = value.priority;
  }
  const written = date !== null;
  if (time && !date) {
    const at = new Date(today.y, today.m, today.d, time.h, time.min);
    date = at.getTime() > now.getTime() ? today : addDays(today, 1);
  }
  // A repeat with no date written: due on its first occurrence (from today, or from tomorrow
  // when the time written has passed today).
  let repeatRule: string | null = null;
  if (repeat) {
    const from = isoDate(date ?? today);
    const due = written ? from : (firstOnOrAfter({ ...repeat, start: from }, from) ?? from);
    if (!written) date = parseIso(due);
    repeatRule = formatRepeat({ ...repeat, start: due });
  }
  // Reminders need a due date: without one, their words stay in the title.
  const reminderValues = accepted.filter((c) => c.value.kind === 'reminder');
  if (reminderValues.length > 0 && !date) {
    for (const c of reminderValues) accepted.splice(accepted.indexOf(c), 1);
  }
  const reminders = date
    ? reminderSet(
        reminderValues.map(({ value }) => {
          const v = value as Extract<Value, { kind: 'reminder' }>;
          if (v.at) return { days: 0, at: v.at };
          // "1 day before" on a task with no time: the day before, at the usual reminder time.
          if (v.minutes === 1440 && !time) return { days: 1, at: DEFAULT_REMINDER_TIME };
          return { minutes: v.minutes as number };
        }),
      )
    : [];

  // S-11: the first person written, and a follow-up (only read when a person was written).
  const person = accepted.find((c) => c.value.kind === 'waiting' && c.value.name);
  const follow = accepted.find((c) => c.value.kind === 'waiting' && c.value.followUp);
  const waitingFor = person ? ((person.value as Extract<Value, { kind: 'waiting' }>).name as string) : null;
  const followUpDate = person && follow ? (follow.value as Extract<Value, { kind: 'waiting' }>).followUp : undefined;

  let stripped = '';
  let cursor = 0;
  for (const { start, end } of accepted) {
    stripped += `${text.slice(cursor, start)} `;
    cursor = end;
  }
  stripped += text.slice(cursor);
  const title = collapse(stripped) || collapse(text);

  return {
    title,
    rawInput: text,
    dueDate: date ? isoDate(date) : null,
    dueTime: time ? `${pad(time.h)}:${pad(time.min)}` : null,
    important: priority === 0 ? null : priority >= 2,
    urgent: priority === 3 ? true : null,
    listId,
    tags: parsedTags,
    repeatRule,
    reminders,
    waitingFor,
    followUpOn: followUpDate ? isoDate(followUpDate) : null,
    tokens: accepted.map(({ start, end, value }) => ({
      kind: value.kind,
      start,
      end,
      text: text.slice(start, end),
      label: tokenLabel(value, today, { day: date ? isoDate(date) : isoDate(today), hasTime: time !== null }),
    })),
  };
}

/** "waiting for" and "follow up" are one kind but two parts: one of each is accepted. */
function sameWaitingPart(a: Value, b: Value): boolean {
  if (a.kind !== 'waiting' || b.kind !== 'waiting') return true;
  return (a.name !== undefined) === (b.name !== undefined);
}

function dateValue(date: LocalDate): Value {
  return { kind: 'date', date };
}

function timeValue(h: number, min: number): Value | null {
  return h <= 23 && min <= 59 ? { kind: 'time', h, min } : null;
}

/** A day + month (+ optional year); without a year, a date already past rolls to next year. */
function calendarDate(today: LocalDate, d: number, m: number, year?: string): Value | null {
  let y = year ? Number(year) : today.y;
  if (!isValidDate(y, m, d)) {
    if (year || !isValidDate(y + 1, m, d)) return null; // 29 Feb: try next year
    y += 1;
  }
  if (!year && compare({ y, m, d }, today) < 0) {
    if (!isValidDate(y + 1, m, d)) return null;
    y += 1;
  }
  return dateValue({ y, m, d });
}

function isValidDate(y: number, m: number, d: number): boolean {
  if (m < 0 || m > 11 || d < 1) return false;
  const date = new Date(y, m, d);
  return date.getMonth() === m && date.getDate() === d;
}

function addDays(date: LocalDate, days: number): LocalDate {
  const next = new Date(date.y, date.m, date.d + days);
  return { y: next.getFullYear(), m: next.getMonth(), d: next.getDate() };
}

function weekday(date: LocalDate): number {
  return new Date(date.y, date.m, date.d).getDay();
}

/** Monday = 1 … Sunday = 7. */
function isoWeekday(date: LocalDate): number {
  return weekday(date) || 7;
}

/** The next occurrence of a weekday, counting today. */
function nextWeekday(today: LocalDate, name: string): LocalDate {
  const target = WEEKDAYS[name.toLowerCase()];
  return addDays(today, (target - weekday(today) + 7) % 7);
}

function compare(a: LocalDate, b: LocalDate): number {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}

function isoDate(date: LocalDate): string {
  return `${date.y}-${pad(date.m + 1)}-${pad(date.d)}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function parseIso(day: string): LocalDate {
  const [y, m, d] = day.split('-').map(Number);
  return { y, m: m - 1, d };
}

function tokenLabel(value: Value, today: LocalDate, context: { day: string; hasTime: boolean }): string {
  if (value.kind === 'repeat') return describeRepeat({ ...value.draft, start: context.day });
  if (value.kind === 'reminder') {
    if (value.at) return `Remind on the day at ${value.at}`;
    if (value.minutes === 1440 && !context.hasTime) return `Remind 1 day before at ${DEFAULT_REMINDER_TIME}`;
    return `Remind ${reminderLabel({ minutes: value.minutes as number }, context.hasTime).replace(/^On the day/, 'on the day')}`;
  }
  if (value.kind === 'waiting') {
    if (value.name) return `Waiting for ${value.name}`;
    const day = value.followUp as LocalDate;
    if (compare(day, today) === 0) return 'Follow up today';
    if (compare(day, addDays(today, 1)) === 0) return 'Follow up tomorrow';
    return `Follow up ${DAY_SHORT[weekday(day)]} ${day.d} ${MONTH_SHORT[day.m]}`;
  }
  if (value.kind === 'time') return `${pad(value.h)}:${pad(value.min)}`;
  if (value.kind === 'priority') return PRIORITY_LABEL[value.priority];
  if (value.kind === 'list') return `List: ${value.name}`;
  if (value.kind === 'tag') return value.tagId ? `#${value.name}` : `New tag: ${value.name}`;
  const { date } = value;
  if (compare(date, today) === 0) return 'Today';
  if (compare(date, addDays(today, 1)) === 0) return 'Tomorrow';
  const base = `${DAY_SHORT[weekday(date)]} ${date.d} ${MONTH_SHORT[date.m]}`;
  return date.y === today.y ? base : `${base} ${date.y}`;
}
