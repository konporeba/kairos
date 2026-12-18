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
    const read = [{ title: 'Standup', start: '09:30', end: '09:45' }];
    expect(replaceScreenshotMeetings(existing, '2026-12-21', read)).toEqual({ remove: ['old-shot'], add: read });
  });

  it('a reading with no meetings removes nothing', () => {
    expect(replaceScreenshotMeetings([meeting('old-shot')], '2026-12-21', [])).toEqual({ remove: [], add: [] });
  });
});

describe('readingMessage', () => {
  it('says how many meetings were read, or why not', () => {
    expect(readingMessage({ meetings: [{ title: 'a', start: '09:00', end: '10:00' }] })).toBe('Read 1 meeting.');
    expect(readingMessage({ meetings: [], note: 'Afternoon was cut off.' })).toBe(
      'No meetings found for today; your meetings were left as they were. Afternoon was cut off.',
    );
    expect(readingMessage(null)).toBe("Couldn't read the screenshot. Add meetings by hand or try again.");
  });
});
