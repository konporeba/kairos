// The TickTick-style date picker's logic (pure): the month grid, quick days, time slots, a task's
// date, time, duration and range, and the repeat presets offered for a day.

import {
  describeRepeat,
  draftOf,
  formatRepeat,
  isPlain,
  nthLabel,
  nthOf,
  parseRepeat,
  type RepeatDraft,
  type RepeatFrom,
  sameDraft,
  WEEKDAYS,
  weekdayOf,
  withStart,
} from '@/lib/recurrence';
import { type Reminder, sameReminder } from '@/lib/reminders';

const DAY_MS = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** What the picker edits: the task's dates, time, length, reminders and repeat. */
export type WhenValue = {
  dueDate: string | null;
  dueTime: string | null;
  durationMinutes: number | null;
  startDate: string | null;
  startTime: string | null;
  reminders: Reminder[];
  repeat: RepeatDraft | null;
  repeatFrom: RepeatFrom;
};

export const EMPTY_WHEN: WhenValue = {
  dueDate: null,
  dueTime: null,
  durationMinutes: null,
  startDate: null,
  startTime: null,
  reminders: [],
  repeat: null,
  repeatFrom: 'due',
};

// --- Days -----------------------------------------------------------------------------------------

function toMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function fromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return fromMs(toMs(day) + n * DAY_MS);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

/** The same day n months on (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const total = m - 1 + n;
  const year = y + Math.floor(total / 12);
  const month0 = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  return fromMs(Date.UTC(year, month0, Math.min(d, last)));
}

/** TickTick's quick picks: today, tomorrow, next Monday ("next week"), and the same day next month. */
export function quickDays(today: string): { today: string; tomorrow: string; nextWeek: string; nextMonth: string } {
  return {
    today,
    tomorrow: addDays(today, 1),
    nextWeek: addDays(today, 8 - weekdayOf(today)),
    nextMonth: addMonths(today, 1),
  };
}

/** A month as 6 weeks of 7 days, Monday first, with the days of the months around it. */
export function monthGrid(year: number, month0: number): string[][] {
  const first = fromMs(Date.UTC(year, month0, 1));
  const start = addDays(first, 1 - weekdayOf(first));
  return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
}

export function monthTitle(year: number, month0: number): string {
  return `${MONTHS[month0]} ${year}`;
}

/** The year and month of the month `n` months from (year, month0). */
export function shiftMonth(year: number, month0: number, n: number): { year: number; month0: number } {
  const total = month0 + n;
  return { year: year + Math.floor(total / 12), month0: ((total % 12) + 12) % 12 };
}

export function monthOf(day: string): { year: number; month0: number } {
  const [y, m] = day.split('-').map(Number);
  return { year: y, month0: m - 1 };
}

export const WEEKDAY_INITIALS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/** "Mon, 28 Dec" (with the year when it is not this year's). */
export function shortDay(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const year = y === Number(today.slice(0, 4)) ? '' : ` ${y}`;
  return `${DAYS_SHORT[weekdayOf(day) - 1]}, ${d} ${MONTHS_SHORT[m - 1]}${year}`;
}

// --- Times ----------------------------------------------------------------------------------------

export function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

export function fromMinutes(total: number): string {
  const day = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(day / 60)).padStart(2, '0')}:${String(day % 60).padStart(2, '0')}`;
}

/** Every `step` minutes of a day, "00:00" … "23:30". */
export function timeSlots(step = 30): string[] {
  return Array.from({ length: Math.floor(1440 / step) }, (_, i) => fromMinutes(i * step));
}

/** The next whole hour after `now`'s clock time, for a time picked on a day without one. */
export function nextHour(now: Date): string {
  return fromMinutes(Math.min(23, now.getHours() + 1) * 60);
}

/**
 * Reads a typed time: "15", "15:30", "7.45", "3pm", "7:30 am". Null when it is not one.
 */
export function parseTime(text: string): string | null {
  const m = /^\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*$/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  return fromMinutes(h * 60 + min);
}

// --- Ranges (the Duration tab) --------------------------------------------------------------------

export type Range = { allDay: boolean; startDate: string; startTime: string; endDate: string; endTime: string };

/**
 * The task's span as TickTick's Duration tab shows it. Same day with a time and a length: from
 * the due time for its length. Over days: from the start date to the due date. Otherwise one
 * hour from the due time (or from the next hour), on the due date or `today`.
 */
export function rangeOf(value: WhenValue, today: string, now: Date): Range {
  if (value.startDate && value.dueDate && value.startDate < value.dueDate) {
    const allDay = !value.startTime && !value.dueTime;
    return {
      allDay,
      startDate: value.startDate,
      startTime: value.startTime ?? '09:00',
      endDate: value.dueDate,
      endTime: value.dueTime ?? '10:00',
    };
  }
  const day = value.dueDate ?? today;
  const start = value.dueTime ?? nextHour(now);
  const length = value.durationMinutes ?? 60;
  const end = toMinutes(start) + length;
  return {
    allDay: value.dueDate !== null && !value.dueTime,
    startDate: day,
    startTime: start,
    endDate: end >= 1440 ? addDays(day, Math.floor(end / 1440)) : day,
    endTime: fromMinutes(end),
  };
}

/**
 * A span set on the Duration tab, back as the task's fields. One day, timed: due at the start time
 * with the length (no start date). All day on one day: just the due date. Over days: start and
 * due dates (with their times when timed), no length.
 */
export function fromRange(range: Range): Pick<WhenValue, 'dueDate' | 'dueTime' | 'durationMinutes' | 'startDate' | 'startTime'> {
  const endDate = range.endDate < range.startDate ? range.startDate : range.endDate;
  if (endDate === range.startDate) {
    if (range.allDay) return { dueDate: endDate, dueTime: null, durationMinutes: null, startDate: null, startTime: null };
    const minutes = toMinutes(range.endTime) - toMinutes(range.startTime);
    return { dueDate: endDate, dueTime: range.startTime, durationMinutes: minutes > 0 ? minutes : null, startDate: null, startTime: null };
  }
  // A timed span ending just after midnight on the next day is still one evening's work.
  const gap = daysBetween(range.startDate, endDate);
  if (!range.allDay && gap === 1 && toMinutes(range.endTime) <= toMinutes(range.startTime)) {
    const minutes = 1440 - toMinutes(range.startTime) + toMinutes(range.endTime);
    return { dueDate: range.startDate, dueTime: range.startTime, durationMinutes: minutes, startDate: null, startTime: null };
  }
  return range.allDay
    ? { dueDate: endDate, dueTime: null, durationMinutes: null, startDate: range.startDate, startTime: null }
    : { dueDate: endDate, dueTime: range.endTime, durationMinutes: null, startDate: range.startDate, startTime: range.startTime };
}

// --- Labels ---------------------------------------------------------------------------------------

/** The picker's value in a few words, for the date chip: "Mon, 28 Dec, 10:00–11:00", "Today", "No date". */
export function whenLabel(value: WhenValue, today: string): string {
  if (!value.dueDate) return 'No date';
  const dayWord = (day: string) => (day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : day === addDays(today, -1) ? 'Yesterday' : shortDay(day, today));
  if (value.startDate && value.startDate < value.dueDate) {
    const from = `${dayWord(value.startDate)}${value.startTime ? `, ${value.startTime}` : ''}`;
    const to = `${dayWord(value.dueDate)}${value.dueTime ? `, ${value.dueTime}` : ''}`;
    return `${from} – ${to}`;
  }
  if (!value.dueTime) return dayWord(value.dueDate);
  const end = value.durationMinutes ? `–${fromMinutes(toMinutes(value.dueTime) + value.durationMinutes)}` : '';
  return `${dayWord(value.dueDate)}, ${value.dueTime}${end}`;
}

// --- Repeat presets -------------------------------------------------------------------------------

export type RepeatPreset = { key: string; label: string; draft: RepeatDraft };

/** TickTick's repeat list for a day: daily, weekly on its weekday, every weekday, monthly on its day or its nth weekday, yearly on its date. */
export function repeatPresets(day: string): RepeatPreset[] {
  const [, m, d] = day.split('-').map(Number);
  const weekday = weekdayOf(day);
  const nth = nthOf(day);
  const out: RepeatPreset[] = [
    { key: 'daily', label: 'Daily', draft: { freq: 'daily', interval: 1 } },
    { key: 'weekly', label: `Weekly (${DAYS_LONG[weekday - 1]})`, draft: { freq: 'weekly', interval: 1, byDay: [weekday] } },
    { key: 'weekdays', label: 'Every weekday (Mon–Fri)', draft: { freq: 'weekly', interval: 1, byDay: [...WEEKDAYS] } },
    { key: 'monthly', label: `Monthly (on day ${d})`, draft: { freq: 'monthly', interval: 1, byMonthDay: d } },
    { key: 'monthly-nth', label: `Monthly (the ${nthLabel(nth.n)} ${DAYS_SHORT[weekday - 1]})`, draft: { freq: 'monthly', interval: 1, byNth: nth } },
  ];
  // The last weekday too, when the day is both the 4th and the last of its kind.
  if (nth.n === 4 && nthOf(day, true).n === -1) {
    out.push({ key: 'monthly-last', label: `Monthly (the last ${DAYS_SHORT[weekday - 1]})`, draft: { freq: 'monthly', interval: 1, byNth: { n: -1, day: weekday } } });
  }
  out.push({ key: 'yearly', label: `Yearly (${d} ${MONTHS_SHORT[m - 1]})`, draft: { freq: 'yearly', interval: 1 } });
  return out;
}

/** The repeat in words for the picker's Repeat row. */
export function repeatLabel(draft: RepeatDraft | null, from: RepeatFrom, day: string): string {
  if (!draft) return 'None';
  return describeRepeat({ ...draft, start: day }, from);
}

/** The task's dates as the picker shows them. */
export function whenOf(task: {
  dueDate: string | null;
  dueTime: string | null;
  durationMinutes?: number | null;
  startDate?: string | null;
  startTime?: string | null;
  reminders?: Reminder[] | null;
  repeatRule?: string | null;
  repeatFrom?: RepeatFrom | null;
}): WhenValue {
  return {
    dueDate: task.dueDate,
    dueTime: task.dueTime,
    durationMinutes: task.durationMinutes ?? null,
    startDate: task.startDate ?? null,
    startTime: task.startTime ?? null,
    reminders: task.reminders ?? [],
    repeat: draftOf(parseRepeat(task.repeatRule ?? null)),
    repeatFrom: task.repeatFrom ?? 'due',
  };
}

/**
 * The one edit that takes a task from its dates to the picked ones, sending only what changed, by
 * the task page's rules: no time without a due day; reminders and the repeat only with a due day
 * (the server clears them without one); the repeat's anchor moves only when the due day or the
 * repeat changed, so a rolled-over copy keeps its series.
 */
export function whenEdit(task: Parameters<typeof whenOf>[0], next: WhenValue): Record<string, unknown> {
  const was = whenOf(task);
  const fields: Record<string, unknown> = {};
  const dueTime = next.dueDate ? next.dueTime : null;
  const startTime = next.startDate ? next.startTime : null;
  if (next.dueDate !== was.dueDate) fields.due_date = next.dueDate;
  if (dueTime !== was.dueTime) fields.due_time = dueTime;
  if (next.startDate !== was.startDate) fields.start_date = next.startDate;
  if (startTime !== was.startTime) fields.start_time = startTime;
  if (next.durationMinutes !== was.durationMinutes) fields.duration_minutes = next.durationMinutes;
  if (!next.dueDate) return fields;
  if (next.reminders.length !== was.reminders.length || next.reminders.some((r, i) => !sameReminder(r, was.reminders[i]))) {
    fields.reminders = next.reminders;
  }
  if (!sameDraft(next.repeat, was.repeat) || (next.repeat && next.dueDate !== was.dueDate)) {
    const rule = next.repeat ? formatRepeat(withStart({ ...next.repeat, start: next.dueDate }, next.dueDate)) : null;
    if (rule !== (task.repeatRule ?? null)) fields.repeat_rule = rule;
  }
  const from: RepeatFrom = next.repeat && isPlain({ ...next.repeat, start: '2000-01-01' }) ? next.repeatFrom : 'due';
  if (from !== was.repeatFrom) fields.repeat_from = from;
  return fields;
}
