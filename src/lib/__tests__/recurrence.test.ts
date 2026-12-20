import {
  describeRepeat,
  draftOf,
  kindOf,
  presetDraft,
  sameDraft,
  firstOnOrAfter,
  formatRepeat,
  keepGap,
  nextAfter,
  nextDue,
  occurrences,
  parseRepeat,
  withStart,
  type RepeatRule,
} from '../recurrence';

// 2026-12-21 is a Monday.
const weekly = (byDay?: number[], interval = 1): RepeatRule => ({ start: '2026-12-21', freq: 'weekly', interval, byDay });

describe('parseRepeat / formatRepeat', () => {
  it('round-trips every rule type', () => {
    const texts = [
      'DTSTART:20261221\nRRULE:FREQ=DAILY;INTERVAL=1',
      'DTSTART:20261221\nRRULE:FREQ=DAILY;INTERVAL=3',
      'DTSTART:20261221\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH',
      'DTSTART:20261221\nRRULE:FREQ=WEEKLY;INTERVAL=2',
      'DTSTART:20261231\nRRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1',
      'DTSTART:20261215\nRRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15;UNTIL=20271231',
      'DTSTART:20240229\nRRULE:FREQ=YEARLY;INTERVAL=1',
    ];
    for (const text of texts) {
      const rule = parseRepeat(text);
      expect(rule).not.toBeNull();
      expect(formatRepeat(rule!)).toBe(text);
    }
  });

  it('defaults INTERVAL to 1 and sorts BYDAY', () => {
    expect(parseRepeat('DTSTART:20261221\nRRULE:FREQ=WEEKLY;BYDAY=TH,MO')).toEqual(weekly([1, 4]));
  });

  it('refuses parts outside our subset', () => {
    for (const text of [
      '',
      'RRULE:FREQ=DAILY',
      'DTSTART:20261221\nRRULE:FREQ=HOURLY',
      'DTSTART:20261221\nRRULE:FREQ=DAILY;COUNT=5',
      'DTSTART:20261221\nRRULE:FREQ=DAILY;BYDAY=MO',
      'DTSTART:20261221\nRRULE:FREQ=WEEKLY;BYMONTHDAY=3',
      'DTSTART:20261221\nRRULE:FREQ=MONTHLY;BYDAY=1MO',
      'DTSTART:20261221\nRRULE:FREQ=MONTHLY;BYMONTHDAY=32',
      'DTSTART:20261221\nRRULE:FREQ=DAILY;INTERVAL=0',
      'DTSTART:20261221\nRRULE:FREQ=DAILY;UNTIL=20261201',
      'DTSTART:20261321\nRRULE:FREQ=DAILY',
      'DTSTART:20261221\nRRULE:FREQ=DAILY;FREQ=WEEKLY',
    ]) {
      expect(parseRepeat(text)).toBeNull();
    }
  });
});

describe('describeRepeat', () => {
  it('names each rule in plain words', () => {
    expect(describeRepeat({ start: '2026-12-21', freq: 'daily', interval: 1 })).toBe('Every day');
    expect(describeRepeat(weekly([1, 3]))).toBe('Every week on Mon, Wed');
    expect(describeRepeat(weekly(undefined, 2))).toBe('Every 2 weeks');
    expect(describeRepeat(weekly([1, 2, 3, 4, 5]))).toBe('Every weekday');
    expect(describeRepeat({ start: '2026-12-31', freq: 'monthly', interval: 1, byMonthDay: -1 })).toBe(
      'Monthly on the last day',
    );
    expect(describeRepeat({ start: '2026-12-21', freq: 'monthly', interval: 1, byMonthDay: 15 })).toBe('Monthly on day 15');
    expect(describeRepeat({ start: '2026-12-21', freq: 'yearly', interval: 1 })).toBe('Every year');
  });

  it('adds from completion for plain rules only, and the end date', () => {
    expect(describeRepeat({ start: '2026-12-21', freq: 'daily', interval: 3 }, 'completion')).toBe(
      'Every 3 days from completion',
    );
    expect(describeRepeat(weekly([1]), 'completion')).toBe('Every week on Mon');
    expect(describeRepeat({ start: '2026-12-21', freq: 'daily', interval: 1, until: '2027-01-31' })).toBe(
      'Every day, until 31 Jan 2027',
    );
  });
});

describe('nextAfter', () => {
  it('steps daily and weekly by N from the anchor', () => {
    const every3 = { start: '2026-12-21', freq: 'daily', interval: 3 } as const;
    expect(nextAfter(every3, '2026-12-21')).toBe('2026-12-24');
    expect(nextAfter(every3, '2026-12-25')).toBe('2026-12-27');
    expect(nextAfter(weekly(undefined, 2), '2026-12-21')).toBe('2027-01-04');
  });

  it('walks weekdays within a week and skips off-weeks', () => {
    expect(nextAfter(weekly([1, 4]), '2026-12-21')).toBe('2026-12-24');
    expect(nextAfter(weekly([1, 4]), '2026-12-24')).toBe('2026-12-28');
    expect(nextAfter(weekly([1, 4], 2), '2026-12-24')).toBe('2027-01-04');
    expect(nextAfter(weekly([1, 2, 3, 4, 5]), '2026-12-25')).toBe('2026-12-28'); // Fri → Mon
  });

  it('falls on the month end when the day is past it', () => {
    const on31 = { start: '2027-01-31', freq: 'monthly', interval: 1 } as const;
    expect(nextAfter(on31, '2027-01-31')).toBe('2027-02-28');
    expect(nextAfter(on31, '2027-02-28')).toBe('2027-03-31');
    expect(nextAfter(on31, '2027-03-31')).toBe('2027-04-30');
    const last = { start: '2026-12-31', freq: 'monthly', interval: 1, byMonthDay: -1 } as const;
    expect(nextAfter(last, '2027-01-31')).toBe('2027-02-28');
    expect(nextAfter({ start: '2024-01-31', freq: 'monthly', interval: 1 }, '2024-01-31')).toBe('2024-02-29');
  });

  it('handles yearly on 29 Feb', () => {
    const leap = { start: '2024-02-29', freq: 'yearly', interval: 1 } as const;
    expect(nextAfter(leap, '2024-02-29')).toBe('2025-02-28');
    expect(nextAfter(leap, '2027-03-01')).toBe('2028-02-29');
  });

  it('counts the anchor only when it is an occurrence', () => {
    // Anchor on Monday, repeats on Wed: the first occurrence is Wednesday.
    expect(firstOnOrAfter(weekly([3]), '2026-12-21')).toBe('2026-12-23');
    expect(firstOnOrAfter(weekly([1]), '2026-12-21')).toBe('2026-12-21');
    expect(firstOnOrAfter({ start: '2026-12-21', freq: 'monthly', interval: 1, byMonthDay: 15 }, '2026-12-21')).toBe(
      '2027-01-15',
    );
  });

  it('ends after UNTIL', () => {
    const rule = { start: '2026-12-21', freq: 'daily', interval: 7, until: '2027-01-04' } as const;
    expect(nextAfter(rule, '2026-12-28')).toBe('2027-01-04');
    expect(nextAfter(rule, '2027-01-04')).toBeNull();
  });
});

describe('nextDue', () => {
  const monThu = weekly([1, 4]);

  it('on time: the occurrence after the due date', () => {
    expect(nextDue(monThu, { due: '2026-12-21', today: '2026-12-21', completedOn: '2026-12-21', from: 'due' })).toBe(
      '2026-12-24',
    );
  });

  it('late: jumps to the next future occurrence', () => {
    // Due Mon 21, done Tue 29: Thu 24 and Mon 28 are past, so Thu 31.
    expect(nextDue(monThu, { due: '2026-12-21', today: '2026-12-29', completedOn: '2026-12-29', from: 'due' })).toBe(
      '2026-12-31',
    );
  });

  it('early: the occurrence after the due date, not after today', () => {
    expect(nextDue(monThu, { due: '2026-12-24', today: '2026-12-22', completedOn: '2026-12-22', from: 'due' })).toBe(
      '2026-12-28',
    );
  });

  it('from completion: completion day plus one interval', () => {
    const every3 = { start: '2026-12-01', freq: 'daily', interval: 3 } as const;
    expect(nextDue(every3, { due: '2026-12-01', today: '2026-12-21', completedOn: '2026-12-21', from: 'completion' })).toBe(
      '2026-12-24',
    );
    const monthly = { start: '2026-12-01', freq: 'monthly', interval: 1 } as const;
    expect(nextDue(monthly, { due: '2027-01-01', today: '2027-01-31', completedOn: '2027-01-31', from: 'completion' })).toBe(
      '2027-02-28',
    );
  });

  it('completion mode is ignored for rules with weekdays', () => {
    expect(nextDue(monThu, { due: '2026-12-21', today: '2026-12-21', completedOn: '2026-12-21', from: 'completion' })).toBe(
      '2026-12-24',
    );
  });

  it('returns null when the series has ended', () => {
    const rule = { start: '2026-12-21', freq: 'daily', interval: 1, until: '2026-12-21' } as const;
    expect(nextDue(rule, { due: '2026-12-21', today: '2026-12-21', completedOn: '2026-12-21', from: 'due' })).toBeNull();
    expect(nextDue(rule, { due: '2026-12-21', today: '2026-12-21', completedOn: '2026-12-21', from: 'completion' })).toBeNull();
  });
});

describe('occurrences, withStart, keepGap', () => {
  it('lists occurrences in a window with a limit', () => {
    expect(occurrences(weekly([1, 4]), '2026-12-22', '2027-01-04')).toEqual(['2026-12-24', '2026-12-28', '2026-12-31', '2027-01-04']);
    expect(occurrences({ start: '2026-12-21', freq: 'daily', interval: 1 }, '2026-12-21', '2027-12-31', 3)).toHaveLength(3);
  });

  it('moves the anchor and drops an end date before it', () => {
    const rule = { start: '2026-12-21', freq: 'daily', interval: 1, until: '2026-12-25' } as const;
    expect(withStart(rule, '2026-12-23')).toEqual({ ...rule, start: '2026-12-23' });
    expect(withStart(rule, '2026-12-28').until).toBeUndefined();
  });

  it('keeps a start date the same distance before the due date', () => {
    expect(keepGap('2026-12-19', '2026-12-21', '2026-12-24')).toBe('2026-12-22');
    expect(keepGap(null, '2026-12-21', '2026-12-24')).toBeNull();
  });
});

describe('editor drafts', () => {
  it('presets around a day and recognises their kind', () => {
    // Thu 24 Dec 2026.
    expect(presetDraft('weekly', '2026-12-24')).toEqual({ freq: 'weekly', interval: 1, byDay: [4] });
    expect(presetDraft('monthly', '2026-12-24')).toEqual({ freq: 'monthly', interval: 1, byMonthDay: 24 });
    expect(kindOf(presetDraft('weekdays', '2026-12-24'))).toBe('weekdays');
    expect(kindOf(presetDraft('weekly', '2026-12-24'))).toBe('weekly');
    expect(kindOf({ freq: 'weekly', interval: 2, byDay: [1, 2, 3, 4, 5] })).toBe('weekly');
  });

  it('compares drafts and strips the anchor', () => {
    const rule = parseRepeat('DTSTART:20261221\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH')!;
    expect(sameDraft(draftOf(rule), { freq: 'weekly', interval: 1, byDay: [1, 4] })).toBe(true);
    expect(sameDraft(draftOf(rule), { freq: 'weekly', interval: 2, byDay: [1, 4] })).toBe(false);
    expect(sameDraft(null, null)).toBe(true);
    expect(sameDraft(draftOf(rule), null)).toBe(false);
  });
});
