import { readingMessage, replaceScreenshotMeetings } from '@/lib/calendar-import';
import type { Meeting } from '@/lib/meetings';

const meeting = (id: string, over: Partial<Meeting> = {}): Meeting => ({
  id,
  planDate: '2026-12-21',
  startsAt: '09:00',
  endsAt: '10:00',
  title: id,
  source: 'screenshot',
  deletedAt: null,
  fieldEditedAt: {},
  fieldSource: {},
  ...over,
});

describe('replaceScreenshotMeetings', () => {
  it("replaces the day's screenshot meetings and keeps the owner's own", () => {
    const existing = [
      meeting('old-shot'),
      meeting('mine', { source: 'owner' }),
      meeting('other-day', { planDate: '2026-12-22' }),
      meeting('already-removed', { deletedAt: '2026-12-21T08:00:00Z' }),
    ];
    const read = [{ title: 'Standup', start: '09:30', end: '09:45', date: '2026-12-21' }];
    expect(replaceScreenshotMeetings(existing, '2026-12-19', read)).toEqual({ remove: ['old-shot'], add: read });
  });

  it('puts each meeting on its own day and replaces only the days the reading covers', () => {
    const existing = [
      meeting('mon-shot'),
      meeting('tue-shot', { planDate: '2026-12-22' }),
      meeting('today-shot', { planDate: '2026-12-19' }),
    ];
    const read = [
      { title: 'Mon', start: '09:00', end: '10:00', date: '2026-12-21' },
      { title: 'Tue', start: '09:00', end: '10:00', date: '2026-12-22' },
    ];
    const result = replaceScreenshotMeetings(existing, '2026-12-19', read);
    expect(result.remove.sort()).toEqual(['mon-shot', 'tue-shot']);
    expect(result.add.map((m) => m.date)).toEqual(['2026-12-21', '2026-12-22']);
  });

  it('a meeting without a date goes on today', () => {
    const read = [{ title: 'Old reply', start: '09:00', end: '10:00' }];
    expect(replaceScreenshotMeetings([], '2026-12-19', read).add).toEqual([{ ...read[0], date: '2026-12-19' }]);
  });

  it('a reading with no meetings removes nothing', () => {
    expect(replaceScreenshotMeetings([meeting('old-shot')], '2026-12-21', [])).toEqual({ remove: [], add: [] });
  });
});

describe('readingMessage', () => {
  const T = '2026-12-19';
  const m = (date: string) => ({ title: 'a', start: '09:00', end: '10:00', date });

  it('names the day the meetings went on', () => {
    expect(readingMessage({ meetings: [m(T)] }, T)).toBe('Read 1 meeting for today.');
    expect(readingMessage({ meetings: [m('2026-12-21'), m('2026-12-21')] }, T)).toBe(
      "Read 2 meetings for Mon 21 Dec. They'll show on Today on that day.",
    );
    expect(readingMessage({ meetings: [m('2026-12-21'), m('2026-12-25'), m('2026-12-22')] }, T)).toBe(
      "Read 3 meetings for 3 days, Mon 21 Dec – Fri 25 Dec. They'll show on Today on those days.",
    );
  });

  it('says when the screenshot had no date', () => {
    expect(readingMessage({ meetings: [m(T)], undated: true, note: 'No date visible.' }, T)).toBe(
      "Read 1 meeting for today. The screenshot shows no date, so they're on today. No date visible.",
    );
  });

  it('says why nothing was read', () => {
    expect(readingMessage({ meetings: [], note: 'Afternoon was cut off.' }, T)).toBe(
      'No meetings found; your meetings were left as they were. Afternoon was cut off.',
    );
    expect(readingMessage(null, T)).toBe("Couldn't read the screenshot. Add meetings by hand or try again.");
  });
});
