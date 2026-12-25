import { allDayLanes, clock, HOUR_MAX, HOUR_MIN, isoWeek, moveFields, snapMinutes, spansDays, zoomed } from '@/lib/calendar-grid';

const task = (fields: Partial<Record<'startDate' | 'startTime' | 'dueDate' | 'dueTime', string | null>>) => ({
  startDate: null,
  startTime: null,
  dueDate: null,
  dueTime: null,
  ...fields,
});

describe('calendar grid', () => {
  it('snaps to 15 minutes inside the day and writes clock times', () => {
    expect(snapMinutes(9 * 60 + 14)).toBe(9 * 60);
    expect(snapMinutes(9 * 60 + 15)).toBe(9 * 60 + 15);
    expect(snapMinutes(-20)).toBe(0);
    expect(snapMinutes(24 * 60 + 5)).toBe(23 * 60 + 45);
    expect(clock(615)).toBe('10:15');
    expect(clock(24 * 60)).toBe('24:00');
  });

  it('zooms in steps inside its bounds', () => {
    expect(zoomed(56, 1)).toBe(70);
    expect(zoomed(56, -1)).toBe(45);
    expect(zoomed(HOUR_MAX, 1)).toBe(HOUR_MAX);
    expect(zoomed(HOUR_MIN, -1)).toBe(HOUR_MIN);
  });

  it('numbers ISO weeks', () => {
    expect(isoWeek('2026-12-25')).toBe(52);
    expect(isoWeek('2026-12-28')).toBe(53);
    expect(isoWeek('2027-01-04')).toBe(1);
    expect(isoWeek('2026-01-01')).toBe(1);
  });

  it('puts all-day items in the first free lane, longer ones first', () => {
    const lanes = allDayLanes([
      { item: 'one', from: 2, to: 2 },
      { item: 'span', from: 0, to: 4 },
      { item: 'two', from: 3, to: 3 },
      { item: 'other', from: 5, to: 6 },
    ]);
    const lane = (name: string) => lanes.find((l) => l.item === name)?.lane;
    expect(lane('span')).toBe(0);
    expect(lane('other')).toBe(0);
    expect(lane('one')).toBe(1);
    expect(lane('two')).toBe(1);
  });

  it('knows a task over several days', () => {
    expect(spansDays(task({ startDate: '2026-12-24', dueDate: '2026-12-28' }))).toBe(true);
    expect(spansDays(task({ startDate: '2026-12-24', dueDate: '2026-12-24' }))).toBe(false);
    expect(spansDays(task({ dueDate: '2026-12-24' }))).toBe(false);
  });

  it('moves the start of a task at its start time, the due of one at its due time', () => {
    expect(moveFields(task({ startDate: '2026-12-24', startTime: '09:00', dueDate: '2026-12-28' }), '2026-12-24', '2026-12-25', '10:30')).toEqual({
      start_date: '2026-12-25',
      start_time: '10:30',
    });
    expect(moveFields(task({ dueDate: '2026-12-24', dueTime: '15:00' }), '2026-12-24', '2026-12-26', '08:00')).toEqual({ due_date: '2026-12-26', due_time: '08:00' });
  });

  it('gives a planned task the time: due that day, or a start before a later deadline', () => {
    expect(moveFields(task({ dueDate: '2026-12-24' }), '2026-12-24', '2026-12-24', '11:00')).toEqual({ due_date: '2026-12-24', due_time: '11:00' });
    expect(moveFields(task({}), '2026-12-24', '2026-12-24', '11:00')).toEqual({ due_date: '2026-12-24', due_time: '11:00' });
    expect(moveFields(task({ dueDate: '2026-12-31' }), '2026-12-24', '2026-12-24', '11:00')).toEqual({ start_date: '2026-12-24', start_time: '11:00' });
    // Over several days: its due time is a deadline, so the move gives it a start.
    expect(moveFields(task({ startDate: '2026-12-28', dueDate: '2026-12-31', dueTime: '17:00' }), '2026-12-31', '2026-12-26', '11:00')).toEqual({
      start_date: '2026-12-26',
      start_time: '11:00',
    });
    // A start day after the new due day moves with it.
    expect(moveFields(task({ startDate: '2026-12-28', dueDate: '2026-12-28', dueTime: '15:00' }), '2026-12-28', '2026-12-26', '11:00')).toEqual({
      due_date: '2026-12-26',
      due_time: '11:00',
      start_date: '2026-12-26',
    });
  });
});
