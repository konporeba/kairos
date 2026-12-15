// On-device parser for one-line captures: understands due dates, times, `!` priority marks,
// `~list` (an existing list) and `#tag` (an existing tag, or a new one), names matched ignoring
// case, spaces and hyphens, written in plain English, removes those words from the title, and reports them as tokens so the UI
// can show them as chips and let the owner dismiss a kind (keeping those words as typed).
// Pure and synchronous: capture never waits on the network. All dates are device-local.

export type TokenKind = 'date' | 'time' | 'priority' | 'list' | 'tag';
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
  tokens: CaptureToken[];
};

type LocalDate = { y: number; m: number; d: number }; // m is 0-based
type Value =
  | { kind: 'date'; date: LocalDate }
  | { kind: 'time'; h: number; min: number }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'list'; listId: string; name: string }
  | { kind: 'tag'; tagId: string | null; name: string };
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

const RULES: Rule[] = [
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
  // Earliest first; at the same start the longer match ("3:30pm" over "3:30").
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);

  const accepted: Candidate[] = [];
  for (const c of candidates) {
    // One of each kind, except tags: a capture can carry several.
    if (c.value.kind !== 'tag' && accepted.some((a) => a.value.kind === c.value.kind)) continue;
    if (accepted.some((a) => c.start < a.end && a.start < c.end)) continue;
    accepted.push(c);
  }
  accepted.sort((a, b) => a.start - b.start);

  let date: LocalDate | null = null;
  let time: { h: number; min: number } | null = null;
  let priority: Priority = 0;
  let listId: string | null = null;
  const parsedTags: { id: string | null; name: string }[] = [];
  const seenTags = new Set<string>();
  for (const { value } of accepted) {
    if (value.kind === 'date') date = value.date;
    else if (value.kind === 'time') time = value;
    else if (value.kind === 'list') listId = value.listId;
    else if (value.kind === 'tag') {
      const key = value.tagId ?? `new:${listKey(value.name)}`;
      if (seenTags.has(key)) continue;
      seenTags.add(key);
      parsedTags.push({ id: value.tagId, name: value.name });
    } else priority = value.priority;
  }
  if (time && !date) {
    const at = new Date(today.y, today.m, today.d, time.h, time.min);
    date = at.getTime() > now.getTime() ? today : addDays(today, 1);
  }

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
    tokens: accepted.map(({ start, end, value }) => ({
      kind: value.kind,
      start,
      end,
      text: text.slice(start, end),
      label: tokenLabel(value, today),
    })),
  };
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

function tokenLabel(value: Value, today: LocalDate): string {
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
