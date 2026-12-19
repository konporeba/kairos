// Meetings read from a work-calendar screenshot (S-05 phase 4). Each meeting goes on the date the
// screenshot shows. A new reading replaces earlier screenshot meetings on the days it covers;
// meetings the owner added or edited by hand always stay, and a reading with no meetings changes
// nothing.
import type { Meeting } from '@/lib/meetings';

/** `date` is missing only in replies from before meetings carried their date. */
export type ReadMeeting = { title: string; start: string; end: string; date?: string };
export type CalendarReading = { meetings: ReadMeeting[]; note?: string; undated?: boolean };
export type DatedMeeting = Required<ReadMeeting>;

/** What to remove and add to apply a reading; a meeting without a date goes on `today`. */
export function replaceScreenshotMeetings(
  existing: Meeting[],
  today: string,
  read: ReadMeeting[],
): { remove: string[]; add: DatedMeeting[] } {
  // A reading with no meetings never clears a day: keep what is there.
  if (read.length === 0) return { remove: [], add: [] };
  const add = read.map((m) => ({ ...m, date: m.date || today }));
  const days = new Set(add.map((m) => m.date));
  return {
    remove: existing.filter((m) => days.has(m.planDate) && m.source === 'screenshot' && !m.deletedAt).map((m) => m.id),
    add,
  };
}

/** "Mon 21 Dec" for a "YYYY-MM-DD". */
export function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** The message shown after a reading: how many meetings, and on which days. */
export function readingMessage(reading: CalendarReading | null, today: string): string {
  if (!reading) return "Couldn't read the screenshot. Add meetings by hand or try again.";
  const n = reading.meetings.length;
  const parts: string[] = [];
  if (n === 0) {
    parts.push('No meetings found; your meetings were left as they were.');
  } else {
    const days = [...new Set(reading.meetings.map((m) => m.date || today))].sort();
    const where =
      days.length === 1
        ? days[0] === today
          ? 'today'
          : dayLabel(days[0])
        : `${days.length} days, ${dayLabel(days[0])} – ${dayLabel(days[days.length - 1])}`;
    parts.push(`Read ${n} meeting${n === 1 ? '' : 's'} for ${where}.`);
    if (reading.undated) parts.push("The screenshot shows no date, so they're on today.");
    else if (!days.includes(today)) parts.push(`They'll show on Today on ${days.length === 1 ? 'that day' : 'those days'}.`);
  }
  if (reading.note) parts.push(reading.note);
  return parts.join(' ');
}
