// Meetings read from a work-calendar screenshot (S-05 phase 4). A new reading replaces the day's
// earlier screenshot meetings; meetings the owner added or edited by hand always stay, and a
// reading with no meetings changes nothing.
import type { Meeting } from '@/lib/meetings';

export type ReadMeeting = { title: string; start: string; end: string };
export type CalendarReading = { meetings: ReadMeeting[]; note?: string };

/** What to remove and add on `date` to apply a reading. */
export function replaceScreenshotMeetings(
  existing: Meeting[],
  date: string,
  read: ReadMeeting[],
): { remove: string[]; add: ReadMeeting[] } {
  // A reading with no meetings never clears the day: keep what is there.
  if (read.length === 0) return { remove: [], add: [] };
  return {
    remove: existing.filter((m) => m.planDate === date && m.source === 'screenshot' && !m.deletedAt).map((m) => m.id),
    add: read,
  };
}

/** The message shown after a reading. */
export function readingMessage(reading: CalendarReading | null): string {
  if (!reading) return "Couldn't read the screenshot. Add meetings by hand or try again.";
  const n = reading.meetings.length;
  const head =
    n === 0
      ? 'No meetings found for today; your meetings were left as they were.'
      : `Read ${n} meeting${n === 1 ? '' : 's'}.`;
  return reading.note ? `${head} ${reading.note}` : head;
}
