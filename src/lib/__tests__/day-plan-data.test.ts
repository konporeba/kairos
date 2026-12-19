import { dayPlanEntity, dayPlanId, pinsOf, planFor } from '@/lib/day-plans';
import { emptyRows } from '@/lib/entities';
import { meetingEntity, meetingsOn } from '@/lib/meetings';
import {
  DEFAULT_HOURS,
  hhmm,
  hoursProblem,
  isWorkDay,
  settingEntity,
  settingsOf,
  typedTime,
  workDaysLabel,
  workDaysOf,
} from '@/lib/settings';
import { overlay, type Change } from '@/lib/sync-model';

const OWNER = 'a0000000-0000-4000-8000-000000000001';
const T1 = 'd1000000-0000-4000-8000-000000000001';
const T2 = 'd1000000-0000-4000-8000-000000000002';

const change = (entity: Change['entity'], rowId: string, fields: Record<string, unknown>, at = '2026-12-19T08:00:00.000Z'): Change => ({
  id: `${entity}-${rowId}-${at}`,
  entity,
  row_id: rowId,
  edited_at: at,
  source: 'owner',
  fields,
});

describe('settings', () => {
  it('defaults to a 08:00-17:00 work day with best hours 08:00-11:00', () => {
    expect(settingsOf([], OWNER)).toMatchObject({ id: OWNER, ...DEFAULT_HOURS });
    expect(DEFAULT_HOURS).toEqual({ workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00' });
  });

  it('reads server times as HH:MM and applies a queued change', () => {
    const row = settingEntity.fromRow({ id: OWNER, work_start: '07:30:00', work_end: '16:00:00', best_start: '07:30:00', best_end: '10:00:00' });
    expect(row).toMatchObject({ workStart: '07:30', workEnd: '16:00', bestEnd: '10:00' });
    const [shown] = overlay(settingEntity, [row], [change('setting', OWNER, { work_end: '17:30' })]);
    expect(shown).toMatchObject({ workEnd: '17:30', pending: true });
  });

  it('a first change creates the row with defaults for the rest', () => {
    const [created] = overlay(settingEntity, [], [change('setting', OWNER, { best_end: '12:00' })]);
    expect(created).toMatchObject({ workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '12:00' });
  });

  it('checks hours before saving', () => {
    expect(hoursProblem({ ...DEFAULT_HOURS })).toBeNull();
    expect(hoursProblem({ ...DEFAULT_HOURS, workEnd: '07:00' })).toMatch(/work day/);
    expect(hoursProblem({ ...DEFAULT_HOURS, bestStart: '11:00' })).toMatch(/Best hours must start/);
    expect(hoursProblem({ ...DEFAULT_HOURS, bestEnd: '18:00' })).toMatch(/inside the work day/);
    expect(hoursProblem({ ...DEFAULT_HOURS, workStart: 'eight' })).toMatch(/08:00/);
    expect(hhmm('8:05')).toBe('08:05');
    expect(hhmm('24:00')).toBeNull();
  });
});

describe('work days (S-07)', () => {
  it('default to Monday-Friday, before and after the first settings change', () => {
    expect(settingsOf([], OWNER).workDays).toEqual([1, 2, 3, 4, 5]);
    expect(settingEntity.fromRow({ id: OWNER }).workDays).toEqual([1, 2, 3, 4, 5]);
    const [created] = overlay(settingEntity, [], [change('setting', OWNER, { work_end: '16:00' })]);
    expect(created.workDays).toEqual([1, 2, 3, 4, 5]);
  });

  it('read the server set and apply a queued change, sorted', () => {
    const row = settingEntity.fromRow({ id: OWNER, work_days: [1, 2, 3, 4, 5] });
    const [shown] = overlay(settingEntity, [row], [change('setting', OWNER, { work_days: [6, 1, 2] })]);
    expect(shown).toMatchObject({ workDays: [1, 2, 6], pending: true });
  });

  it('fall back to the default for anything that is not a valid set', () => {
    expect(workDaysOf([])).toEqual([1, 2, 3, 4, 5]);
    expect(workDaysOf([0, 8])).toEqual([1, 2, 3, 4, 5]);
    expect(workDaysOf([1, 1])).toEqual([1, 2, 3, 4, 5]);
    expect(workDaysOf('mon')).toEqual([1, 2, 3, 4, 5]);
    expect(workDaysOf([7, 6])).toEqual([6, 7]);
  });

  it('tell whether a date is a work day', () => {
    const monFri = { workDays: [1, 2, 3, 4, 5] };
    expect(isWorkDay('2026-12-19', monFri)).toBe(false); // Saturday
    expect(isWorkDay('2026-12-21', monFri)).toBe(true); // Monday
    expect(isWorkDay('2026-12-20', { workDays: [7] })).toBe(true); // Sunday
  });

  it('read as a short label', () => {
    expect(workDaysLabel([1, 2, 3, 4, 5])).toBe('Mon–Fri');
    expect(workDaysLabel([1, 2, 3, 4, 5, 6, 7])).toBe('Every day');
    expect(workDaysLabel([1, 3, 5])).toBe('Mon, Wed, Fri');
    expect(workDaysLabel([6, 7])).toBe('Sat, Sun');
  });
});

describe('meetings', () => {
  it('needs a date and both times to exist', () => {
    expect(overlay(meetingEntity, [], [change('meeting', 'm1', { title: 'x' })])).toEqual([]);
    const [m] = overlay(meetingEntity, [], [
      change('meeting', 'm1', { plan_date: '2026-12-19', starts_at: '10:00', ends_at: '11:00', title: '  Standup ', source: 'screenshot' }),
    ]);
    expect(m).toMatchObject({ planDate: '2026-12-19', startsAt: '10:00', endsAt: '11:00', title: 'Standup', source: 'screenshot' });
  });

  it('lists a day\'s live meetings by start time', () => {
    const rows = [
      meetingEntity.fromRow({ id: 'b', plan_date: '2026-12-19', starts_at: '14:00:00', ends_at: '15:00:00', title: 'B', source: 'owner' }),
      meetingEntity.fromRow({ id: 'a', plan_date: '2026-12-19', starts_at: '09:00:00', ends_at: '10:00:00', title: 'A', source: 'owner' }),
      meetingEntity.fromRow({ id: 'c', plan_date: '2026-12-20', starts_at: '09:00:00', ends_at: '10:00:00', title: 'C', source: 'owner' }),
      meetingEntity.fromRow({ id: 'd', plan_date: '2026-12-19', starts_at: '11:00:00', ends_at: '12:00:00', title: 'D', source: 'owner', deleted_at: '2026-12-19T08:00:00Z' }),
    ];
    expect(meetingsOn(rows, '2026-12-19').map((m) => m.title)).toEqual(['A', 'B']);
  });

  it('keeps two weeks back and everything ahead', () => {
    const now = new Date(2026, 11, 19, 9, 0);
    const base = { id: 'x', startsAt: '09:00', endsAt: '10:00', title: '', source: 'owner' as const, deletedAt: null, fieldEditedAt: {}, fieldSource: {} };
    expect(meetingEntity.keep({ ...base, planDate: '2026-12-05' }, now)).toBe(true);
    expect(meetingEntity.keep({ ...base, planDate: '2026-12-04' }, now)).toBe(false);
    expect(meetingEntity.fullFetchFilters(now)).toEqual(['plan_date.gte.2026-12-05']);
  });
});

describe('day plans', () => {
  it('has one id per owner and day, uuid-shaped', () => {
    const id = dayPlanId(OWNER, '2026-12-19');
    expect(id).toBe(dayPlanId(OWNER, '2026-12-19'));
    expect(id).not.toBe(dayPlanId(OWNER, '2026-12-20'));
    expect(id).not.toBe(dayPlanId('b0000000-0000-4000-8000-000000000002', '2026-12-19'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('keeps only valid pins and a set as the order, like the server', () => {
    expect(pinsOf({ [T1]: '15:00', [T2]: '25:00', nope: '09:00' })).toEqual({ [T1]: '15:00' });
    expect(pinsOf(['x'])).toEqual({});
    const id = dayPlanId(OWNER, '2026-12-19');
    const [plan] = overlay(dayPlanEntity, [], [
      change('day_plan', id, { plan_date: '2026-12-19', task_order: [T2, T1, T2], pins: { [T1]: '15:00' } }),
      change('day_plan', id, { approved_at: '2026-12-19T08:01:00.000Z' }, '2026-12-19T08:01:00.000Z'),
    ]);
    expect(plan).toMatchObject({ taskOrder: [T2, T1], pins: { [T1]: '15:00' }, approvedAt: '2026-12-19T08:01:00.000Z' });
    expect(planFor([plan], '2026-12-19')?.id).toBe(id);
    expect(planFor([plan], '2026-12-20')).toBeNull();
  });

  it('new entities start empty in stored rows', () => {
    expect(emptyRows()).toMatchObject({ setting: [], meeting: [], day_plan: [] });
  });
});

describe('typedTime', () => {
  it('reads times typed on the number keypad, without a colon', () => {
    expect(typedTime('0900')).toBe('09:00');
    expect(typedTime('930')).toBe('09:30');
    expect(typedTime('9')).toBe('09:00');
    expect(typedTime('17')).toBe('17:00');
    expect(typedTime('1745')).toBe('17:45');
  });

  it('reads colon and separator forms', () => {
    expect(typedTime('9:05')).toBe('09:05');
    expect(typedTime('9.30')).toBe('09:30');
    expect(typedTime('9,30')).toBe('09:30');
    expect(typedTime('08:00:00')).toBe('08:00');
  });

  it('refuses what is not a time', () => {
    expect(typedTime('2400')).toBeNull();
    expect(typedTime('960')).toBeNull();
    expect(typedTime('')).toBeNull();
    expect(typedTime('12345')).toBeNull();
    expect(typedTime('9am')).toBeNull();
  });
});
