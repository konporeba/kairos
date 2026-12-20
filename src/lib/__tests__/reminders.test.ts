import { dueNow, parseReminderText, reminderLabel, reminderMoments, reminderPresets, reminderSet, zonedInstant } from '@/lib/reminders';

const W = 'Europe/Warsaw';
const iso = (task: Parameters<typeof reminderMoments>[0], tz = W) => reminderMoments(task, tz).map((m) => m.key);

describe('reminderSet', () => {
  it('keeps valid shapes once, in order, at most 3', () => {
    expect(
      reminderSet([
        { minutes: 15 },
        { minutes: 7 },
        { days: 1, at: '18:00' },
        { minutes: 15 },
        { days: 8, at: '09:00' },
        { days: 0, at: '24:00' },
        'x',
        { days: 2, at: '09:00' },
        { minutes: 0 },
      ]),
    ).toEqual([{ minutes: 15 }, { days: 1, at: '18:00' }, { days: 2, at: '09:00' }]);
    expect(reminderSet('nope')).toEqual([]);
  });
});

// Parity cases: the same inputs and answers are in supabase/tests/reminder_job.test.sql.
describe('reminderMoments (parity with sync.reminder_moments)', () => {
  it('a timed task: minutes before the due time, in winter (UTC+1)', () => {
    expect(iso({ dueDate: '2027-01-15', dueTime: '14:00', reminders: [{ minutes: 15 }, { minutes: 0 }, { minutes: 1440 }] })).toEqual([
      '2027-01-14T13:00:00.000Z',
      '2027-01-15T12:45:00.000Z',
      '2027-01-15T13:00:00.000Z',
    ]);
  });

  it('summer time (UTC+2) and the days-before shape', () => {
    expect(iso({ dueDate: '2027-07-01', dueTime: null, reminders: [{ days: 0, at: '09:00' }, { days: 1, at: '18:00' }] })).toEqual([
      '2027-06-30T16:00:00.000Z',
      '2027-07-01T07:00:00.000Z',
    ]);
  });

  it('a minutes reminder on a task with no time fires on the day at 09:00', () => {
    expect(iso({ dueDate: '2027-01-15', dueTime: null, reminders: [{ minutes: 30 }] })).toEqual(['2027-01-15T08:00:00.000Z']);
  });

  it('across the spring change: "1 day before" is exactly 24 hours (09:00 winter time the day before)', () => {
    expect(iso({ dueDate: '2027-03-28', dueTime: '10:00', reminders: [{ minutes: 0 }, { minutes: 1440 }] })).toEqual([
      '2027-03-27T08:00:00.000Z',
      '2027-03-28T08:00:00.000Z',
    ]);
  });

  it('across the autumn change', () => {
    expect(iso({ dueDate: '2027-10-31', dueTime: '09:00', reminders: [{ minutes: 0 }, { days: 1, at: '09:00' }] })).toEqual([
      '2027-10-30T07:00:00.000Z',
      '2027-10-31T08:00:00.000Z',
    ]);
  });

  it('another time zone', () => {
    expect(iso({ dueDate: '2027-07-01', dueTime: '09:00', reminders: [{ minutes: 0 }] }, 'Europe/London')).toEqual(['2027-07-01T08:00:00.000Z']);
  });

  it('none without a due date; an unknown zone falls back to Warsaw; same moment once', () => {
    expect(iso({ dueDate: null, dueTime: null, reminders: [{ minutes: 0 }] })).toEqual([]);
    expect(iso({ dueDate: '2027-01-15', dueTime: '09:00', reminders: [{ minutes: 0 }] }, 'Mars/Base')).toEqual(['2027-01-15T08:00:00.000Z']);
    expect(iso({ dueDate: '2027-01-15', dueTime: '09:00', reminders: [{ minutes: 0 }, { days: 0, at: '09:00' }] })).toEqual(['2027-01-15T08:00:00.000Z']);
  });

  it('a time skipped by the spring change counts with the winter offset', () => {
    expect(zonedInstant('2027-03-28', '02:30', W).toISOString()).toBe('2027-03-28T01:30:00.000Z');
  });
});

describe('dueNow', () => {
  const base = { completedAt: null, deletedAt: null };
  const now = new Date('2027-01-15T13:10:00Z');
  const tasks = [
    { ...base, id: 'a', dueDate: '2027-01-15', dueTime: '14:00', reminders: [{ minutes: 15 }, { minutes: 1440 }] }, // 12:45Z fired
    { ...base, id: 'b', dueDate: '2027-01-15', dueTime: '18:00', reminders: [{ minutes: 0 }] }, // later today
    { ...base, id: 'c', dueDate: '2027-01-15', dueTime: null, reminders: [{ days: 0, at: '09:00' }] }, // 08:00Z fired
    { ...base, id: 'd', dueDate: '2027-01-15', dueTime: '14:00', reminders: [{ minutes: 15 }], completedAt: '2027-01-15T10:00:00Z' },
    { ...base, id: 'e', dueDate: '2027-01-14', dueTime: '10:00', reminders: [{ minutes: 0 }] }, // yesterday
  ];

  it('fired today on open tasks, latest moment per task, newest first', () => {
    expect(dueNow(tasks, W, now).map((i) => [i.task.id, i.key])).toEqual([
      ['a', '2027-01-15T12:45:00.000Z'],
      ['c', '2027-01-15T08:00:00.000Z'],
    ]);
  });

  it("counts today from midnight in the owner's zone, not the device's", () => {
    // Tokyo is UTC+9: 00:30 there on 15 Jan is 15:30Z on 14 Jan; "today" there starts at 15:00Z on 14 Jan.
    const tokyo = [{ ...base, id: 't', dueDate: '2027-01-15', dueTime: '00:30', reminders: [{ minutes: 0 }] }];
    expect(dueNow(tokyo, 'Asia/Tokyo', new Date('2027-01-14T16:00:00Z')).map((i) => i.task.id)).toEqual(['t']);
    // Fired yesterday in Tokyo (23:50 on 14 Jan = 14:50Z): not today any more.
    const late = [{ ...base, id: 'y', dueDate: '2027-01-14', dueTime: '23:50', reminders: [{ minutes: 0 }] }];
    expect(dueNow(late, 'Asia/Tokyo', new Date('2027-01-14T16:00:00Z'))).toEqual([]);
  });

  it('"Got it" hides that moment on this device', () => {
    expect(dueNow(tasks, W, now, new Set(['a|2027-01-15T12:45:00.000Z'])).map((i) => i.task.id)).toEqual(['c']);
  });
});

describe('labels and presets', () => {
  it('describes each shape', () => {
    expect(reminderLabel({ minutes: 0 }, true)).toBe('At the due time');
    expect(reminderLabel({ minutes: 15 }, true)).toBe('15 min before');
    expect(reminderLabel({ minutes: 60 }, true)).toBe('1 hour before');
    expect(reminderLabel({ minutes: 1440 }, true)).toBe('1 day before');
    expect(reminderLabel({ minutes: 15 }, false)).toBe('On the day at 09:00');
    expect(reminderLabel({ days: 0, at: '09:00' }, false)).toBe('On the day at 09:00');
    expect(reminderLabel({ days: 2, at: '18:00' }, false)).toBe('2 days before at 18:00');
  });

  it('timed tasks get minute presets, untimed ones day presets', () => {
    expect(reminderPresets(true)[0]).toEqual({ minutes: 0 });
    expect(reminderPresets(false)[0]).toEqual({ days: 0, at: '09:00' });
  });
});

describe('parseReminderText', () => {
  it('reads a time on the day, or days before at a time', () => {
    expect(parseReminderText('7:30')).toEqual({ days: 0, at: '07:30' });
    expect(parseReminderText('at 6pm')).toEqual({ days: 0, at: '18:00' });
    expect(parseReminderText('2 days before at 7:30')).toEqual({ days: 2, at: '07:30' });
    expect(parseReminderText('1 day before 18.15')).toEqual({ days: 1, at: '18:15' });
  });

  it('refuses what it cannot use', () => {
    for (const text of ['', 'soon', '25:00', '8 days before at 9', '13pm', '9:75']) expect(parseReminderText(text)).toBeNull();
  });
});
