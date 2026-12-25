// Repeating tasks: our own subset of iCalendar RRULE, stored on a task as
//   DTSTART:YYYYMMDD\nRRULE:FREQ=…;INTERVAL=n[;BYDAY=MO,WE|2WE|-1MO][;BYMONTHDAY=15|-1][;UNTIL=YYYYMMDD]
// (BYDAY with a number, monthly only: "the 2nd Wednesday", "the last Monday".)
// All arithmetic is on calendar days ("YYYY-MM-DD"), in UTC, so the device's zone never shifts a day.

export type Freq = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type RepeatFrom = 'due' | 'completion';

export type RepeatRule = {
  /** The anchor: the first day of the series ("YYYY-MM-DD"). Moves when the owner edits the due date. */
  start: string;
  freq: Freq;
  /** Every N days / weeks / months / years (1 or more). */
  interval: number;
  /** Weekly only: ISO weekdays, 1 = Monday … 7 = Sunday, sorted. */
  byDay?: number[];
  /** Monthly only: day of the month 1–31, or -1 for the last day. */
  byMonthDay?: number;
  /** Monthly only, instead of byMonthDay: the nth weekday (n 1–4, or -1 for the last; ISO day). */
  byNth?: { n: number; day: number };
  /** Last day the series may land on ("YYYY-MM-DD"), inclusive. */
  until?: string;
};

export const REPEAT_FROM: readonly RepeatFrom[] = ['due', 'completion'];
export const MAX_INTERVAL = 365;
export const WEEKDAYS = [1, 2, 3, 4, 5] as const;

const DAY_MS = 86_400_000;
const FREQS: Record<string, Freq> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
const BYDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// --- Day arithmetic -------------------------------------------------------------------------------

function toMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function fromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function plusDays(day: string, n: number): string {
  return fromMs(toMs(day) + n * DAY_MS);
}

function diffDays(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

/** ISO weekday, 1 = Monday … 7 = Sunday. */
function isoWeekday(day: string): number {
  return ((new Date(toMs(day)).getUTCDay() + 6) % 7) + 1;
}

function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

/** The day in month (year, month0) for a wanted month day; past the end falls on the last day; -1 = last. */
function dayInMonth(year: number, month0: number, wanted: number): string {
  const last = daysInMonth(year, month0);
  const day = wanted === -1 ? last : Math.min(wanted, last);
  return fromMs(Date.UTC(year, month0, day));
}

function parts(day: string): { y: number; m: number; d: number } {
  const [y, m, d] = day.split('-').map(Number);
  return { y, m: m - 1, d };
}

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = toMs(value);
  return Number.isFinite(ms) && fromMs(ms) === value;
}

// --- Stored form ----------------------------------------------------------------------------------

function compact(day: string): string {
  return day.replace(/-/g, '');
}

function expand(text: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  return isDay(day) ? day : null;
}

/** Parses the stored form; anything outside our subset gives null. */
export function parseRepeat(text: string | null | undefined): RepeatRule | null {
  if (typeof text !== 'string') return null;
  const lines = text.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 2 || !lines[0].startsWith('DTSTART:') || !lines[1].startsWith('RRULE:')) return null;
  const start = expand(lines[0].slice('DTSTART:'.length));
  if (!start) return null;

  const fields = new Map<string, string>();
  for (const part of lines[1].slice('RRULE:'.length).split(';')) {
    const [key, value, extra] = part.split('=');
    if (!key || value === undefined || extra !== undefined || fields.has(key)) return null;
    fields.set(key, value);
  }

  const freq = FREQS[fields.get('FREQ') ?? ''];
  if (!freq) return null;
  const rule: RepeatRule = { start, freq, interval: 1 };

  for (const [key, value] of fields) {
    switch (key) {
      case 'FREQ':
        break;
      case 'INTERVAL': {
        if (!/^\d+$/.test(value)) return null;
        const n = Number(value);
        if (n < 1 || n > MAX_INTERVAL) return null;
        rule.interval = n;
        break;
      }
      case 'BYDAY': {
        if (freq === 'monthly') {
          const nth = /^(-1|[1-4])(MO|TU|WE|TH|FR|SA|SU)$/.exec(value);
          if (!nth) return null;
          rule.byNth = { n: Number(nth[1]), day: BYDAY_CODES.indexOf(nth[2]) + 1 };
          break;
        }
        if (freq !== 'weekly') return null;
        const days = value.split(',').map((code) => BYDAY_CODES.indexOf(code) + 1);
        if (days.some((d) => d === 0) || new Set(days).size !== days.length) return null;
        rule.byDay = days.sort((a, b) => a - b);
        break;
      }
      case 'BYMONTHDAY': {
        if (freq !== 'monthly' || !/^(-1|\d{1,2})$/.test(value)) return null;
        const n = Number(value);
        if (n !== -1 && (n < 1 || n > 31)) return null;
        rule.byMonthDay = n;
        break;
      }
      case 'UNTIL': {
        const until = expand(value);
        if (!until || until < start) return null;
        rule.until = until;
        break;
      }
      default:
        return null;
    }
  }
  if (rule.byNth && rule.byMonthDay !== undefined) return null;
  return rule;
}

/** Writes the stored form. */
export function formatRepeat(rule: RepeatRule): string {
  const parts = [`FREQ=${rule.freq.toUpperCase()}`, `INTERVAL=${rule.interval}`];
  if (rule.freq === 'weekly' && rule.byDay?.length) {
    parts.push(`BYDAY=${[...rule.byDay].sort((a, b) => a - b).map((d) => BYDAY_CODES[d - 1]).join(',')}`);
  }
  if (rule.freq === 'monthly' && rule.byNth) parts.push(`BYDAY=${rule.byNth.n}${BYDAY_CODES[rule.byNth.day - 1]}`);
  else if (rule.freq === 'monthly' && rule.byMonthDay !== undefined) parts.push(`BYMONTHDAY=${rule.byMonthDay}`);
  if (rule.until) parts.push(`UNTIL=${compact(rule.until)}`);
  return `DTSTART:${compact(rule.start)}\nRRULE:${parts.join(';')}`;
}

/** A plain rule: every N days / weeks / months / years, with no weekdays or month day. Only these can repeat from completion. */
export function isPlain(rule: RepeatRule): boolean {
  return !rule.byDay?.length && rule.byMonthDay === undefined && !rule.byNth;
}

/** The same rule anchored on another day (the owner moved the due date). */
export function withStart(rule: RepeatRule, start: string): RepeatRule {
  const next = { ...rule, start };
  if (next.until && next.until < start) delete next.until;
  return next;
}

// --- Description ----------------------------------------------------------------------------------

/** "1st", "2nd", "3rd", "4th", "last". */
export function nthLabel(n: number): string {
  return n === -1 ? 'last' : n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
}

function isEveryWeekday(rule: RepeatRule): boolean {
  return (
    rule.freq === 'weekly' &&
    rule.interval === 1 &&
    rule.byDay?.length === WEEKDAYS.length &&
    WEEKDAYS.every((d, i) => rule.byDay?.[i] === d)
  );
}

function every(n: number, one: string, many: string): string {
  return n === 1 ? `Every ${one}` : `Every ${n} ${many}`;
}

function longDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** "Every week on Mon, Wed", "Every 2 weeks", "Monthly on the last day", "Every weekday" … */
export function describeRepeat(rule: RepeatRule, from: RepeatFrom = 'due'): string {
  let text: string;
  if (isEveryWeekday(rule)) {
    text = 'Every weekday';
  } else if (rule.freq === 'daily') {
    text = every(rule.interval, 'day', 'days');
  } else if (rule.freq === 'weekly') {
    text = every(rule.interval, 'week', 'weeks');
    if (rule.byDay?.length) text += ` on ${rule.byDay.map((d) => DAY_SHORT[d - 1]).join(', ')}`;
  } else if (rule.freq === 'monthly') {
    const base = rule.interval === 1 ? 'Monthly' : `Every ${rule.interval} months`;
    if (rule.byNth) text = `${base} on the ${nthLabel(rule.byNth.n)} ${DAY_SHORT[rule.byNth.day - 1]}`;
    else if (rule.byMonthDay === -1) text = `${base} on the last day`;
    else if (rule.byMonthDay !== undefined) text = `${base} on day ${rule.byMonthDay}`;
    else text = rule.interval === 1 ? 'Every month' : base;
  } else {
    text = every(rule.interval, 'year', 'years');
  }
  if (from === 'completion' && isPlain(rule)) text += ' from completion';
  if (rule.until) text += `, until ${longDay(rule.until)}`;
  return text;
}

// --- Stepping -------------------------------------------------------------------------------------

/** The first occurrence strictly after `after`, or null when the series has ended. */
export function nextAfter(rule: RepeatRule, after: string): string | null {
  const found = firstAfter(rule, after);
  if (found === null || (rule.until && found > rule.until)) return null;
  return found;
}

function firstAfter(rule: RepeatRule, after: string): string | null {
  const { start, interval } = rule;
  if (after < start) {
    // The anchor itself counts when it is an occurrence; otherwise step from the day before it.
    if (matchesStart(rule)) return start;
    after = plusDays(start, -1);
  }

  if (rule.freq === 'daily' || (rule.freq === 'weekly' && !rule.byDay?.length)) {
    const step = rule.freq === 'daily' ? interval : interval * 7;
    const k = Math.floor(Math.max(0, diffDays(start, after)) / step) + 1;
    return plusDays(start, k * step);
  }

  if (rule.freq === 'weekly') {
    const monday0 = plusDays(start, 1 - isoWeekday(start));
    const weeksIn = Math.floor(diffDays(monday0, after) / 7);
    let week = Math.max(0, Math.floor(weeksIn / interval) * interval);
    for (let guard = 0; guard < 4; guard++, week += interval) {
      const monday = plusDays(monday0, week * 7);
      for (const d of rule.byDay ?? []) {
        const day = plusDays(monday, d - 1);
        if (day >= start && day > after) return day;
      }
    }
    return null;
  }

  const s = parts(start);
  const a = parts(after);
  if (rule.freq === 'monthly') {
    const wanted = rule.byMonthDay ?? s.d;
    const monthsIn = (a.y - s.y) * 12 + (a.m - s.m);
    let k = Math.max(0, Math.floor(monthsIn / interval) * interval);
    for (let guard = 0; guard < 4; guard++, k += interval) {
      const total = s.m + k;
      const y = s.y + Math.floor(total / 12);
      const day = rule.byNth ? nthWeekday(y, total % 12, rule.byNth.n, rule.byNth.day) : dayInMonth(y, total % 12, wanted);
      if (day >= start && day > after) return day;
    }
    return null;
  }

  // Yearly: same month and day; 29 Feb falls on 28 Feb in other years.
  let k = Math.max(0, Math.floor((a.y - s.y) / interval) * interval);
  for (let guard = 0; guard < 4; guard++, k += interval) {
    const day = dayInMonth(s.y + k, s.m, s.d);
    if (day >= start && day > after) return day;
  }
  return null;
}

/** Whether the anchor day is itself an occurrence (weekly rules may start on a day not in BYDAY). */
function matchesStart(rule: RepeatRule): boolean {
  if (rule.freq === 'weekly' && rule.byDay?.length) return rule.byDay.includes(isoWeekday(rule.start));
  if (rule.freq === 'monthly' && rule.byNth) {
    const s = parts(rule.start);
    return nthWeekday(s.y, s.m, rule.byNth.n, rule.byNth.day) === rule.start;
  }
  if (rule.freq === 'monthly' && rule.byMonthDay !== undefined) {
    const s = parts(rule.start);
    return dayInMonth(s.y, s.m, rule.byMonthDay) === rule.start;
  }
  return true;
}

/** The nth ISO weekday of a month (n 1–4, or -1 for the last). */
function nthWeekday(year: number, month0: number, n: number, day: number): string {
  if (n === -1) {
    const last = dayInMonth(year, month0, -1);
    return plusDays(last, -((isoWeekday(last) - day + 7) % 7));
  }
  const first = fromMs(Date.UTC(year, month0, 1));
  return plusDays(first, ((day - isoWeekday(first) + 7) % 7) + (n - 1) * 7);
}

/** Where a day sits in its month as "the nth weekday": its n (1–4, or -1 when it is the last one) and ISO day. */
export function nthOf(day: string, preferLast = false): { n: number; day: number } {
  const p = parts(day);
  const weekday = isoWeekday(day);
  const isLast = p.d + 7 > daysInMonth(p.y, p.m);
  const n = Math.ceil(p.d / 7);
  return { n: isLast && (preferLast || n > 4) ? -1 : n, day: weekday };
}

/** The day `n` rule units after `day` (month ends clamp: 31 Jan + 1 month = 28/29 Feb). */
function addUnits(day: string, freq: Freq, n: number): string {
  if (freq === 'daily') return plusDays(day, n);
  if (freq === 'weekly') return plusDays(day, n * 7);
  const p = parts(day);
  if (freq === 'monthly') {
    const total = p.m + n;
    return dayInMonth(p.y + Math.floor(total / 12), total % 12, p.d);
  }
  return dayInMonth(p.y + n, p.m, p.d);
}

export type NextDueInput = {
  /** The completed task's due date. */
  due: string | null;
  /** The owner's today. */
  today: string;
  /** The day the task was completed (the owner's today, usually). */
  completedOn: string;
  from: RepeatFrom;
};

/**
 * The next copy's due date, or null when the series has ended.
 * From the due date: the first occurrence after max(due, today) — a late completion skips missed ones,
 * an early one goes to the occurrence after the due date. From completion (plain rules only):
 * completedOn plus one interval.
 */
export function nextDue(rule: RepeatRule, { due, today, completedOn, from }: NextDueInput): string | null {
  if (from === 'completion' && isPlain(rule)) {
    const day = addUnits(completedOn, rule.freq, rule.interval);
    return rule.until && day > rule.until ? null : day;
  }
  const base = due && due > today ? due : today;
  return nextAfter(rule, base);
}

/** The first occurrence on or after `day` (the due date to set when a repeat is chosen). */
export function firstOnOrAfter(rule: RepeatRule, day: string): string | null {
  return nextAfter(rule, plusDays(day, -1));
}

/** The day of the series' `count`th occurrence (counting from its anchor), for "ends after N times". */
export function nthOccurrence(rule: RepeatRule, count: number): string | null {
  let day = firstOnOrAfter({ ...rule, until: undefined }, rule.start);
  for (let i = 1; day !== null && i < Math.max(1, Math.floor(count)); i++) day = nextAfter({ ...rule, until: undefined }, day);
  return day;
}

/** Occurrences from `fromDay` to `toDay` (inclusive), at most `limit` of them. */
export function occurrences(rule: RepeatRule, fromDay: string, toDay: string, limit = 100): string[] {
  const out: string[] = [];
  let day = firstOnOrAfter(rule, fromDay);
  while (day !== null && day <= toDay && out.length < limit) {
    out.push(day);
    day = nextAfter(rule, day);
  }
  return out;
}

/** Shifts a "YYYY-MM-DD" by the gap between two others (keeps a start date the same distance before due). */
export function keepGap(start: string | null, oldDue: string | null, newDue: string): string | null {
  if (!start || !oldDue) return null;
  return plusDays(newDue, diffDays(oldDue, start));
}

// --- Editor drafts --------------------------------------------------------------------------------

/** A rule without its anchor: what the editor holds; the anchor is the due date on save. */
export type RepeatDraft = Omit<RepeatRule, 'start'>;
export type RepeatKind = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly';
export const REPEAT_KINDS: readonly RepeatKind[] = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
export const REPEAT_KIND_LABEL: Record<RepeatKind, string> = {
  daily: 'Daily',
  weekdays: 'Every weekday',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
};

export function draftOf(rule: RepeatRule | null): RepeatDraft | null {
  if (!rule) return null;
  const { start: _start, ...draft } = rule;
  return draft;
}

export function kindOf(draft: RepeatDraft): RepeatKind {
  if (isEveryWeekday({ ...draft, start: '2000-01-03' })) return 'weekdays';
  return draft.freq;
}

/** The draft a kind starts from, around `day` (the due date, or today): weekly on its weekday, monthly on its day. */
export function presetDraft(kind: RepeatKind, day: string): RepeatDraft {
  switch (kind) {
    case 'weekdays':
      return { freq: 'weekly', interval: 1, byDay: [...WEEKDAYS] };
    case 'weekly':
      return { freq: 'weekly', interval: 1, byDay: [isoWeekday(day)] };
    case 'monthly':
      return { freq: 'monthly', interval: 1, byMonthDay: parts(day).d };
    default:
      return { freq: kind, interval: 1 };
  }
}

export function sameDraft(a: RepeatDraft | null, b: RepeatDraft | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.freq === b.freq &&
    a.interval === b.interval &&
    (a.byDay ?? []).join() === (b.byDay ?? []).join() &&
    a.byMonthDay === b.byMonthDay &&
    (a.byNth ? `${a.byNth.n}:${a.byNth.day}` : '') === (b.byNth ? `${b.byNth.n}:${b.byNth.day}` : '') &&
    a.until === b.until
  );
}

/** ISO weekday of a day (1 = Monday). */
export function weekdayOf(day: string): number {
  return isoWeekday(day);
}

export const WEEKDAY_SHORT: readonly string[] = DAY_SHORT;
