import { parseCapture } from '@/lib/capture-parser';

// Device-local times. 2026-12-14 is a Monday; 2026-12-18 a Friday; 2026-12-19 a Saturday.
const at = (y: number, m: number, d: number, h = 10, min = 0) => new Date(y, m - 1, d, h, min);
const MONDAY = at(2026, 12, 14);
const FRIDAY = at(2026, 12, 18);
const SATURDAY = at(2026, 12, 19);

describe('parseCapture — dates', () => {
  it('reads a weekday on that weekday as today', () => {
    const p = parseCapture('pay rent fri', FRIDAY);
    expect(p).toMatchObject({ title: 'pay rent', dueDate: '2026-12-18', dueTime: null, important: null, urgent: null });
    expect(p.tokens).toEqual([{ kind: 'date', start: 9, end: 12, text: 'fri', label: 'Today' }]);
  });

  it('reads "next fri" on a Friday as a week later', () => {
    expect(parseCapture('review next fri', FRIDAY)).toMatchObject({ title: 'review', dueDate: '2026-12-25' });
  });

  it('reads "fri" on a Saturday as six days later', () => {
    expect(parseCapture('pay rent fri', SATURDAY).dueDate).toBe('2026-12-25');
  });

  it('accepts weekday spellings', () => {
    expect(parseCapture('a tues', MONDAY).dueDate).toBe('2026-12-15');
    expect(parseCapture('a Thurs', MONDAY).dueDate).toBe('2026-12-17');
    expect(parseCapture('a wednesday', MONDAY).dueDate).toBe('2026-12-16');
    expect(parseCapture('a mon', MONDAY).dueDate).toBe('2026-12-14');
  });

  it('reads today/tomorrow and their short forms', () => {
    expect(parseCapture('a tod', MONDAY).dueDate).toBe('2026-12-14');
    expect(parseCapture('a today', MONDAY).dueDate).toBe('2026-12-14');
    expect(parseCapture('a Tomorrow', MONDAY).dueDate).toBe('2026-12-15');
    expect(parseCapture('a tmr', MONDAY).dueDate).toBe('2026-12-15');
    expect(parseCapture('a tmrw', MONDAY).dueDate).toBe('2026-12-15');
  });

  it('reads "next week" as Monday of next week', () => {
    expect(parseCapture('plan next week', MONDAY)).toMatchObject({ title: 'plan', dueDate: '2026-12-21' });
    expect(parseCapture('plan next week', at(2026, 12, 20)).dueDate).toBe('2026-12-21'); // Sunday
  });

  it('reads "in N days/weeks"', () => {
    expect(parseCapture('call in 3 days', MONDAY)).toMatchObject({ title: 'call', dueDate: '2026-12-17' });
    expect(parseCapture('call in 1 day', MONDAY).dueDate).toBe('2026-12-15');
    expect(parseCapture('call in 2 weeks', MONDAY).dueDate).toBe('2026-12-28');
  });

  it('reads day-month and month-day with an optional year', () => {
    expect(parseCapture('party 20 dec', MONDAY)).toMatchObject({ title: 'party', dueDate: '2026-12-20' });
    expect(parseCapture('party dec 20', MONDAY).dueDate).toBe('2026-12-20');
    expect(parseCapture('party 20 December', MONDAY).dueDate).toBe('2026-12-20');
    expect(parseCapture('party 3 mar 2028', MONDAY).dueDate).toBe('2028-03-03');
  });

  it('rolls a past date without a year to next year', () => {
    const p = parseCapture('renew 15 jan', MONDAY);
    expect(p.dueDate).toBe('2027-01-15');
    expect(p.tokens[0].label).toBe('Fri 15 Jan 2027');
  });

  it('reads numeric dates day first', () => {
    expect(parseCapture('invoice 15/12', MONDAY)).toMatchObject({ title: 'invoice', dueDate: '2026-12-15' });
    expect(parseCapture('invoice 20.12', MONDAY).dueDate).toBe('2026-12-20');
    expect(parseCapture('invoice 1/2/2027', MONDAY).dueDate).toBe('2027-02-01');
    expect(parseCapture('invoice 3/12', MONDAY).dueDate).toBe('2027-12-03');
  });

  it('ignores impossible dates', () => {
    expect(parseCapture('x 31/2', MONDAY)).toMatchObject({ title: 'x 31/2', dueDate: null });
    expect(parseCapture('x 32 dec', MONDAY).dueDate).toBeNull();
  });

  it('keeps a month name that is not next to a day number', () => {
    expect(parseCapture('may report', MONDAY)).toMatchObject({ title: 'may report', dueDate: null, tokens: [] });
  });

  it('only matches whole words', () => {
    expect(parseCapture('fridge todo sunday', MONDAY).tokens.map((t) => t.text)).toEqual(['sunday']);
    expect(parseCapture('monthly report', MONDAY).dueDate).toBeNull();
  });

  it('parses "sun" in "buy sun cream", and dismissing date keeps it in the title', () => {
    expect(parseCapture('buy sun cream', MONDAY)).toMatchObject({ title: 'buy cream', dueDate: '2026-12-20' });
    expect(parseCapture('buy sun cream', MONDAY, ['date'])).toMatchObject({
      title: 'buy sun cream',
      dueDate: null,
      tokens: [],
    });
  });

  it('lets the first of two dates win; the second stays in the title', () => {
    expect(parseCapture('call tomorrow or fri', MONDAY)).toMatchObject({
      title: 'call or fri',
      dueDate: '2026-12-15',
    });
  });

  it('keeps the raw text as the title when only understood words were typed', () => {
    expect(parseCapture('tomorrow', MONDAY)).toMatchObject({
      title: 'tomorrow',
      rawInput: 'tomorrow',
      dueDate: '2026-12-15',
    });
  });

  it('rolls month and year over on Dec 31', () => {
    const nye = at(2026, 12, 31);
    expect(parseCapture('a tomorrow', nye).dueDate).toBe('2027-01-01');
    expect(parseCapture('a 1 jan', nye).dueDate).toBe('2027-01-01');
    expect(parseCapture('a 31 dec', nye).dueDate).toBe('2026-12-31');
    expect(parseCapture('a in 1 week', nye).dueDate).toBe('2027-01-07');
    expect(parseCapture('a fri', nye).dueDate).toBe('2027-01-01'); // Dec 31 2026 is a Thursday
  });
});

describe('parseCapture — times', () => {
  it('reads am/pm and 24-hour times', () => {
    expect(parseCapture('a 3pm tomorrow', MONDAY)).toMatchObject({ title: 'a', dueDate: '2026-12-15', dueTime: '15:00' });
    expect(parseCapture('a tomorrow 3:30pm', MONDAY).dueTime).toBe('15:30');
    expect(parseCapture('a tomorrow 12am', MONDAY).dueTime).toBe('00:00');
    expect(parseCapture('a tomorrow 12pm', MONDAY).dueTime).toBe('12:00');
    expect(parseCapture('a tomorrow 15:00', MONDAY).dueTime).toBe('15:00');
    expect(parseCapture('a tomorrow at 9', MONDAY)).toMatchObject({ title: 'a', dueTime: '09:00' });
    expect(parseCapture('a tomorrow at 21', MONDAY).dueTime).toBe('21:00');
  });

  it('reads a time without a date as today when still ahead, else tomorrow', () => {
    expect(parseCapture('call at 9', at(2026, 12, 14, 22))).toMatchObject({
      title: 'call',
      dueDate: '2026-12-15',
      dueTime: '09:00',
    });
    expect(parseCapture('call at 23', at(2026, 12, 14, 22)).dueDate).toBe('2026-12-14');
  });

  it('ignores impossible times', () => {
    expect(parseCapture('a at 25', MONDAY).dueTime).toBeNull();
    expect(parseCapture('a 13pm', MONDAY).dueTime).toBeNull();
    expect(parseCapture('a 10:75', MONDAY).dueTime).toBeNull();
  });

  it('labels the time chip', () => {
    const p = parseCapture('dentist tomorrow 3pm !!!', MONDAY);
    expect(p.tokens.map((t) => [t.kind, t.label])).toEqual([
      ['date', 'Tomorrow'],
      ['time', '15:00'],
      ['priority', 'Important · Urgent'],
    ]);
  });
});

describe('parseCapture — priority marks', () => {
  const marks = (text: string) => {
    const p = parseCapture(text, MONDAY);
    return [p.important, p.urgent];
  };

  it('reads ! marks as importance and urgency', () => {
    expect(parseCapture('a !', MONDAY)).toMatchObject({ title: 'a', important: false, urgent: null });
    expect(marks('a !!')).toEqual([true, null]);
    expect(marks('a !!!')).toEqual([true, true]);
    expect(marks('a !!!!')).toEqual([null, null]);
  });

  it('reads numbered and named marks', () => {
    expect(marks('a !1')).toEqual([false, null]);
    expect(marks('a !2')).toEqual([true, null]);
    expect(marks('a !3')).toEqual([true, true]);
    expect(marks('a !low')).toEqual([false, null]);
    expect(marks('a !med')).toEqual([true, null]);
    expect(marks('a !Medium')).toEqual([true, null]);
    expect(parseCapture('a !high', MONDAY)).toMatchObject({ title: 'a', important: true, urgent: true });
  });

  it('labels the chip by what the mark means', () => {
    expect(parseCapture('a !', MONDAY).tokens[0].label).toBe('Not important');
    expect(parseCapture('report fri !!', MONDAY).tokens.map((t) => t.label)).toEqual(['Fri 18 Dec', 'Important']);
  });

  it('does not read an exclamation at the end of a word', () => {
    expect(parseCapture('wow!', MONDAY)).toMatchObject({ title: 'wow!', important: null, urgent: null });
  });

  it('parses a full line and removes every understood word', () => {
    expect(parseCapture('dentist tomorrow 3pm !!!', MONDAY)).toMatchObject({
      title: 'dentist',
      rawInput: 'dentist tomorrow 3pm !!!',
      dueDate: '2026-12-15',
      dueTime: '15:00',
      important: true,
      urgent: true,
    });
  });

  it('reads #work as a tag, not part of the title', () => {
    const p = parseCapture('report #work fri', MONDAY);
    expect(p).toMatchObject({ title: 'report', tags: [{ id: null, name: 'work' }], dueDate: '2026-12-18' });
  });
});

describe('parseCapture — repeats (S-10)', () => {
  it('reads each repeat phrase and anchors it on the due date', () => {
    const cases: [string, string][] = [
      ['pay rent monthly', 'FREQ=MONTHLY;INTERVAL=1'],
      ['stretch every day', 'FREQ=DAILY;INTERVAL=1'],
      ['stretch daily', 'FREQ=DAILY;INTERVAL=1'],
      ['standup every weekday', 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR'],
      ['gym every mon, wed and fri', 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR'],
      ['review weekly', 'FREQ=WEEKLY;INTERVAL=1'],
      ['water plants every 3 days', 'FREQ=DAILY;INTERVAL=3'],
      ['report every 2 weeks', 'FREQ=WEEKLY;INTERVAL=2'],
      ['backup every other month', 'FREQ=MONTHLY;INTERVAL=2'],
      ['renew insurance yearly', 'FREQ=YEARLY;INTERVAL=1'],
      ['birthday every year', 'FREQ=YEARLY;INTERVAL=1'],
    ];
    for (const [text, rule] of cases) {
      const p = parseCapture(text, MONDAY);
      expect(p.repeatRule).toBe(`DTSTART:${p.dueDate?.replace(/-/g, '')}\nRRULE:${rule}`);
      expect(p.tokens.map((t) => t.kind)).toContain('repeat');
    }
  });

  it('"every monday" is a repeat, not just next Monday', () => {
    const p = parseCapture('gym every thursday', MONDAY);
    expect(p).toMatchObject({ title: 'gym', dueDate: '2026-12-17', repeatRule: 'DTSTART:20261217\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TH' });
    expect(p.tokens).toEqual([expect.objectContaining({ kind: 'repeat', label: 'Every week on Thu' })]);
  });

  it('a written date wins as the first due date; a passed time starts from tomorrow', () => {
    expect(parseCapture('pay rent monthly 1 jan', MONDAY)).toMatchObject({ dueDate: '2027-01-01', repeatRule: 'DTSTART:20270101\nRRULE:FREQ=MONTHLY;INTERVAL=1' });
    // MONDAY is 10:00: 9:30 has passed, so the first weekday from tomorrow.
    expect(parseCapture('standup every weekday at 9:30', MONDAY)).toMatchObject({ dueDate: '2026-12-15', dueTime: '09:30' });
  });

  it('a bare "monthly" repeats only at the end of the line', () => {
    expect(parseCapture('write monthly report', MONDAY)).toMatchObject({ title: 'write monthly report', repeatRule: null, dueDate: null });
    expect(parseCapture('pay rent monthly !! #home', MONDAY).repeatRule).not.toBeNull();
    expect(parseCapture('every month pay rent', MONDAY).repeatRule).not.toBeNull();
  });

  it('dismissing the repeat chip keeps its words', () => {
    expect(parseCapture('pay rent monthly', MONDAY, ['repeat'])).toMatchObject({ title: 'pay rent monthly', repeatRule: null, dueDate: null });
  });
});

describe('parseCapture — reminders (S-10)', () => {
  it('reads reminders before the due time and at a time on the day', () => {
    expect(parseCapture('dentist fri 3pm remind 15m remind 1h', MONDAY)).toMatchObject({
      title: 'dentist',
      reminders: [{ minutes: 15 }, { minutes: 60 }],
    });
    expect(parseCapture('call mum tomorrow remind me at 18:00', MONDAY)).toMatchObject({ title: 'call mum', reminders: [{ days: 0, at: '18:00' }] });
    expect(parseCapture('call mum tomorrow remind 9am', MONDAY).reminders).toEqual([{ days: 0, at: '09:00' }]);
  });

  it('"remind 1d" on a task with no time is the day before at 09:00', () => {
    expect(parseCapture('bins every tue remind 1d', MONDAY)).toMatchObject({ reminders: [{ days: 1, at: '09:00' }], dueDate: '2026-12-15' });
    expect(parseCapture('dentist fri 3pm remind 1d', MONDAY).reminders).toEqual([{ minutes: 1440 }]);
  });

  it('a reminder with no date is ignored and its words stay in the title', () => {
    const p = parseCapture('call mum remind 9am', MONDAY);
    expect(p).toMatchObject({ title: 'call mum remind 9am', reminders: [], dueDate: null });
    expect(p.tokens).toEqual([]);
  });

  it('the full example line', () => {
    expect(parseCapture('Standup every weekday at 9:30 remind 5m', MONDAY)).toMatchObject({
      title: 'Standup',
      dueTime: '09:30',
      reminders: [{ minutes: 5 }],
      repeatRule: 'DTSTART:20261215\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR',
    });
  });
});

describe('parseCapture — waiting for (S-11)', () => {
  it('reads who the task waits on and strips it from the title', () => {
    expect(parseCapture('Report waiting for Anna', MONDAY)).toMatchObject({ title: 'Report', waitingFor: 'Anna', followUpOn: null });
    expect(parseCapture('contract waiting on Anna Kowalska', MONDAY)).toMatchObject({ title: 'contract', waitingFor: 'Anna Kowalska' });
    expect(parseCapture('Anna owes me the budget', MONDAY)).toMatchObject({ title: 'the budget', waitingFor: 'Anna' });
  });

  it('reads a follow-up written with a person', () => {
    expect(parseCapture('Anna owes me the budget follow up in 2 days', MONDAY)).toMatchObject({
      title: 'the budget',
      waitingFor: 'Anna',
      followUpOn: '2026-12-16',
    });
    const parsed = parseCapture('invoice waiting for Ben follow-up fri', MONDAY);
    expect(parsed).toMatchObject({ title: 'invoice', waitingFor: 'Ben', followUpOn: '2026-12-18', dueDate: null });
    expect(parsed.tokens.map((t) => t.label)).toEqual(['Waiting for Ben', 'Follow up Fri 18 Dec']);
  });

  it('keeps a day after the name as the due date, not a surname', () => {
    expect(parseCapture('report waiting for Anna Friday', MONDAY)).toMatchObject({ title: 'report', waitingFor: 'Anna', dueDate: '2026-12-18' });
  });

  it('leaves lowercase words, possessives and lone follow-ups in the title', () => {
    expect(parseCapture('book waiting room', MONDAY)).toMatchObject({ title: 'book waiting room', waitingFor: null });
    expect(parseCapture('waiting for approval', MONDAY)).toMatchObject({ title: 'waiting for approval', waitingFor: null });
    expect(parseCapture("waiting for Anna's reply", MONDAY)).toMatchObject({ waitingFor: null });
    expect(parseCapture('follow up in 2 days on the offer', MONDAY)).toMatchObject({ title: 'follow up on the offer', waitingFor: null, followUpOn: null, dueDate: '2026-12-16' });
  });

  it('does not read a day, an acronym, a mid-line title or a mid-line "owes me" as a person', () => {
    expect(parseCapture('Read Waiting for Godot', MONDAY)).toMatchObject({ title: 'Read Waiting for Godot', waitingFor: null });
    expect(parseCapture('waiting for Monday call notes', MONDAY)).toMatchObject({ waitingFor: null });
    expect(parseCapture('Waiting for IT ticket', MONDAY)).toMatchObject({ title: 'Waiting for IT ticket', waitingFor: null });
    expect(parseCapture('Remind John owes me 50 zl', MONDAY)).toMatchObject({ title: 'Remind John owes me 50 zl', waitingFor: null });
    // A capital "Waiting" still starts the line or follows punctuation.
    expect(parseCapture('Waiting for Anna: budget', MONDAY)).toMatchObject({ waitingFor: 'Anna' });
    expect(parseCapture('Budget - Waiting on Ben', MONDAY)).toMatchObject({ waitingFor: 'Ben' });
  });

  it('dismissing the chip keeps the words', () => {
    expect(parseCapture('Report waiting for Anna', MONDAY, ['waiting'])).toMatchObject({ title: 'Report waiting for Anna', waitingFor: null });
  });
});
