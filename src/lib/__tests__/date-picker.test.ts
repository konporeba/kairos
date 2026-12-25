import {
  addMonths,
  EMPTY_WHEN,
  fromRange,
  monthGrid,
  parseTime,
  quickDays,
  rangeOf,
  repeatPresets,
  timeSlots,
  whenEdit,
  whenLabel,
  whenOf,
} from '@/lib/date-picker';

const now = new Date('2026-12-25T10:20:00');

describe('days', () => {
  it('offers today, tomorrow, next Monday and the same day next month', () => {
    expect(quickDays('2026-12-25')).toEqual({ today: '2026-12-25', tomorrow: '2026-12-26', nextWeek: '2026-12-28', nextMonth: '2027-01-25' });
    // From a Monday, next week is the Monday after.
    expect(quickDays('2026-12-28').nextWeek).toBe('2027-01-04');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
  });

  it('lays a month out in Monday-first weeks', () => {
    const grid = monthGrid(2026, 11);
    expect(grid).toHaveLength(6);
    expect(grid[0][0]).toBe('2026-11-30');
    expect(grid[0][1]).toBe('2026-12-01');
    expect(grid[5][6]).toBe('2027-01-10');
  });
});

describe('times', () => {
  it('reads typed times', () => {
    expect(parseTime('15')).toBe('15:00');
    expect(parseTime('7.45')).toBe('07:45');
    expect(parseTime('3pm')).toBe('15:00');
    expect(parseTime('12 am')).toBe('00:00');
    expect(parseTime('25:00')).toBeNull();
    expect(parseTime('soon')).toBeNull();
  });

  it('lists the day in half hours', () => {
    expect(timeSlots()).toHaveLength(48);
    expect(timeSlots()[19]).toBe('09:30');
  });
});

describe('ranges', () => {
  it('shows a timed task with a length as its span', () => {
    expect(rangeOf({ ...EMPTY_WHEN, dueDate: '2026-12-28', dueTime: '10:00', durationMinutes: 90 }, '2026-12-25', now)).toEqual({
      allDay: false,
      startDate: '2026-12-28',
      startTime: '10:00',
      endDate: '2026-12-28',
      endTime: '11:30',
    });
    // Nothing set: an hour from the next hour, today.
    expect(rangeOf(EMPTY_WHEN, '2026-12-25', now)).toMatchObject({ startDate: '2026-12-25', startTime: '11:00', endTime: '12:00', allDay: false });
  });

  it('saves one day as a due time with a length, and days as a start and due date', () => {
    expect(fromRange({ allDay: false, startDate: '2026-12-28', startTime: '10:00', endDate: '2026-12-28', endTime: '11:30' })).toEqual({
      dueDate: '2026-12-28',
      dueTime: '10:00',
      durationMinutes: 90,
      startDate: null,
      startTime: null,
    });
    expect(fromRange({ allDay: true, startDate: '2026-12-28', startTime: '09:00', endDate: '2026-12-30', endTime: '10:00' })).toEqual({
      dueDate: '2026-12-30',
      dueTime: null,
      durationMinutes: null,
      startDate: '2026-12-28',
      startTime: null,
    });
    // An evening running past midnight stays one task with a length.
    expect(fromRange({ allDay: false, startDate: '2026-12-28', startTime: '22:00', endDate: '2026-12-29', endTime: '00:30' })).toMatchObject({
      dueDate: '2026-12-28',
      dueTime: '22:00',
      durationMinutes: 150,
    });
    const back = fromRange({ allDay: false, startDate: '2026-12-28', startTime: '09:00', endDate: '2026-12-30', endTime: '17:00' });
    expect(rangeOf({ ...EMPTY_WHEN, ...back }, '2026-12-25', now)).toMatchObject({ startDate: '2026-12-28', startTime: '09:00', endDate: '2026-12-30', endTime: '17:00' });
  });
});

describe('labels and presets', () => {
  it('says the date in a few words', () => {
    expect(whenLabel(EMPTY_WHEN, '2026-12-25')).toBe('No date');
    expect(whenLabel({ ...EMPTY_WHEN, dueDate: '2026-12-25' }, '2026-12-25')).toBe('Today');
    expect(whenLabel({ ...EMPTY_WHEN, dueDate: '2026-12-28', dueTime: '10:00', durationMinutes: 60 }, '2026-12-25')).toBe('Mon, 28 Dec, 10:00–11:00');
    expect(whenLabel({ ...EMPTY_WHEN, dueDate: '2027-01-02' }, '2026-12-25')).toBe('Sat, 2 Jan 2027');
  });

  it('offers repeats around the day', () => {
    const labels = repeatPresets('2026-12-28').map((p) => p.label);
    expect(labels).toEqual([
      'Daily',
      'Weekly (Monday)',
      'Every weekday (Mon–Fri)',
      'Monthly (on day 28)',
      'Monthly (the 4th Mon)',
      'Monthly (the last Mon)',
      'Yearly (28 Dec)',
    ]);
  });
});

describe('whenEdit', () => {
  const task = {
    dueDate: '2026-12-21',
    dueTime: '09:00',
    durationMinutes: 30,
    startDate: null,
    startTime: null,
    reminders: [{ minutes: 15 }],
    repeatRule: 'DTSTART:20261221\nRRULE:FREQ=WEEKLY',
    repeatFrom: 'due' as const,
  };

  it('sends nothing when nothing changed', () => {
    expect(whenEdit(task, whenOf(task))).toEqual({});
  });

  it('moves the repeat anchor with the due day and keeps time and reminders', () => {
    expect(whenEdit(task, { ...whenOf(task), dueDate: '2026-12-24' })).toEqual({
      due_date: '2026-12-24',
      repeat_rule: 'DTSTART:20261224\nRRULE:FREQ=WEEKLY;INTERVAL=1',
    });
  });

  it('clears the time with the due day and leaves reminders and repeat to the server', () => {
    expect(whenEdit(task, { ...whenOf(task), dueDate: null })).toEqual({ due_date: null, due_time: null });
  });

  it('sends changed reminders and a new repeat', () => {
    const next = { ...whenOf(task), reminders: [{ minutes: 0 }], repeat: { freq: 'daily' as const, interval: 1 } };
    expect(whenEdit(task, next)).toEqual({ reminders: [{ minutes: 0 }], repeat_rule: 'DTSTART:20261221\nRRULE:FREQ=DAILY;INTERVAL=1' });
  });
});
