// Habit rules (S-24). 2027-01-04 is a Monday.
import {
  archiveSchedule,
  canCheckIn,
  checkinWindow,
  daysOff,
  editSchedule,
  type Habit,
  habitCheckinEntity,
  habitCheckinId,
  habitEntity,
  type HabitSchedule,
  habitStreak,
  isArchived,
  normaliseSchedules,
  retargetSchedule,
  scheduleLabel,
  scheduleOn,
  streakLabel,
  targetOn,
  todayHabit,
  unarchiveSchedule,
  weekStartOf,
} from '@/lib/habits';
import { overlay, type Change } from '@/lib/sync-model';

const H = '24a00000-0000-4000-8000-000000000001';

function habit(schedules: HabitSchedule[], target = 1, over: Partial<Habit> = {}): Habit {
  return { id: H, name: 'Read', target, reminderTime: null, schedules, sortOrder: 0, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over };
}
const checkins = (days: (string | [string, number])[]) =>
  days.map((d) => (typeof d === 'string' ? { habitId: H, day: d, count: 1 } : { habitId: H, day: d[0], count: d[1] }));
const none = new Set<string>();
const outcomes = (s: ReturnType<typeof habitStreak>) => s.history.map((p) => `${p.start}:${p.outcome}`);

const DAILY: HabitSchedule = { from: '2027-01-04', kind: 'daily' };
const MWF: HabitSchedule = { from: '2027-01-04', kind: 'weekdays', days: [1, 3, 5] };
const THREE_A_WEEK: HabitSchedule = { from: '2027-01-04', kind: 'weekly', per_week: 3 };

describe('habitStreak: day habits', () => {
  it('an MWF habit skipping Tuesday keeps its streak', () => {
    const s = habitStreak(habit([MWF]), checkins(['2027-01-04', '2027-01-06']), '2027-01-07', none);
    expect(outcomes(s)).toEqual(['2027-01-04:hit', '2027-01-05:skip', '2027-01-06:hit']);
    expect(s).toMatchObject({ streak: 2, unit: 'day', freezes: 2 });
  });

  it('an extra Tuesday check-in counts as a hit', () => {
    const s = habitStreak(habit([MWF]), checkins(['2027-01-04', '2027-01-05', '2027-01-06']), '2027-01-07', none);
    expect(s.streak).toBe(3);
  });

  it('a missed scheduled day uses a freeze, and a third miss resets to 0', () => {
    const one = habitStreak(habit([DAILY]), checkins(['2027-01-04', '2027-01-06']), '2027-01-07', none);
    expect(outcomes(one)).toEqual(['2027-01-04:hit', '2027-01-05:freeze', '2027-01-06:hit']);
    expect(one).toMatchObject({ streak: 2, freezes: 1 });

    const three = habitStreak(habit([DAILY]), checkins(['2027-01-04']), '2027-01-08', none);
    expect(outcomes(three)).toEqual(['2027-01-04:hit', '2027-01-05:freeze', '2027-01-06:freeze', '2027-01-07:miss']);
    expect(three).toMatchObject({ streak: 0, freezes: 0 });
  });

  it('five hits earn a freeze back, never past 2', () => {
    const full = habitStreak(habit([DAILY]), checkins(['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08']), '2027-01-09', none);
    expect(full).toMatchObject({ streak: 5, freezes: 2, hitsTowardFreeze: 0 });

    const earned = habitStreak(
      habit([DAILY]),
      checkins(['2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09']),
      '2027-01-10',
      none,
    );
    expect(outcomes(earned)[0]).toBe('2027-01-04:freeze');
    expect(earned).toMatchObject({ streak: 5, freezes: 2 });
  });

  it('today undone is pending, not a miss', () => {
    const s = habitStreak(habit([DAILY]), checkins(['2027-01-04']), '2027-01-05', none);
    expect(outcomes(s)).toEqual(['2027-01-04:hit']);
    expect(s).toMatchObject({ streak: 1, freezes: 2 });
    const done = habitStreak(habit([DAILY]), checkins(['2027-01-04', '2027-01-05']), '2027-01-05', none);
    expect(done.streak).toBe(2);
  });

  it('a day off skips a daily habit, from day plans and from closed plan days older than 14 days', () => {
    const off = daysOff({ dayPlans: [{ planDate: '2027-01-05', dayOff: true }], planDays: [{ day: '2027-01-04', outcome: 'off' }] });
    const s = habitStreak(habit([DAILY]), checkins(['2027-01-06']), '2027-01-07', off);
    expect(outcomes(s)).toEqual(['2027-01-04:skip', '2027-01-05:skip', '2027-01-06:hit']);
    expect(s).toMatchObject({ streak: 1, freezes: 2 });
  });

  it('a count below the target is not done', () => {
    const s = habitStreak(habit([DAILY], 8), checkins([['2027-01-04', 8], ['2027-01-05', 5]]), '2027-01-06', none);
    expect(outcomes(s)).toEqual(['2027-01-04:hit', '2027-01-05:freeze']);
  });

  it('raising the target today leaves past one-tap days done (review F2)', () => {
    // The habit's own target is now 3; its entries keep the target each had.
    const schedules = retargetSchedule(habit([{ ...DAILY, target: 1 }], 1), 3, '2027-01-07');
    expect(schedules).toEqual([{ ...DAILY, target: 1 }, { from: '2027-01-07', kind: 'daily', target: 3 }]);
    const h = habit(schedules, 3);
    expect([targetOn(h, '2027-01-06'), targetOn(h, '2027-01-07')]).toEqual([1, 3]);
    const s = habitStreak(h, checkins(['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07']), '2027-01-08', none);
    // Thursday's single tap is below its new target of 3: a freeze, the past stays hits.
    expect(outcomes(s)).toEqual(['2027-01-04:hit', '2027-01-05:hit', '2027-01-06:hit', '2027-01-07:freeze']);
    expect(todayHabit(h, checkins([['2027-01-08', 2]]), '2027-01-08', none)).toMatchObject({ target: 3, count: 2, done: false });
    // An entry without its own target falls back to the habit's.
    expect(targetOn(habit([DAILY], 5), '2027-01-06')).toBe(5);
  });

  it('a new target on an archived habit waits in its paused entry for Unarchive (review F2)', () => {
    const paused = archiveSchedule(habit([{ ...MWF, target: 2 }], 2), '2027-01-08');
    const retargeted = retargetSchedule(habit(paused, 2), 5, '2027-01-08');
    expect(retargeted).toEqual([{ ...MWF, target: 2 }, { from: '2027-01-08', kind: 'paused', resume: { kind: 'weekdays', days: [1, 3, 5], target: 5 } }]);
    expect(unarchiveSchedule(habit(retargeted, 5), '2027-01-09')).toEqual([
      ...retargeted,
      { from: '2027-01-09', kind: 'weekdays', days: [1, 3, 5], target: 5 },
    ]);
    expect(retargetSchedule(habit(retargeted, 5), 5, '2027-01-08')).toBe(retargeted);
  });

  it('switching daily → MWF today leaves yesterday\'s daily miss as it was', () => {
    const schedules = editSchedule(habit([DAILY]), { kind: 'weekdays', days: [1, 3, 5] }, '2027-01-08');
    expect(schedules).toEqual([DAILY, { from: '2027-01-08', kind: 'weekdays', days: [1, 3, 5] }]);
    const s = habitStreak(habit(schedules), checkins(['2027-01-04', '2027-01-05', '2027-01-06']), '2027-01-08', none);
    // Thursday was a daily day then: a freeze, not a skip.
    expect(outcomes(s)).toEqual(['2027-01-04:hit', '2027-01-05:hit', '2027-01-06:hit', '2027-01-07:freeze']);
  });

  it('paused days skip and the habit counts as archived', () => {
    const h = habit([DAILY, { from: '2027-01-06', kind: 'paused' }]);
    const s = habitStreak(h, checkins(['2027-01-04', '2027-01-05']), '2027-01-10', none);
    expect(outcomes(s).slice(2)).toEqual(['2027-01-06:skip', '2027-01-07:skip', '2027-01-08:skip', '2027-01-09:skip']);
    expect(s.streak).toBe(2);
    expect(isArchived(h)).toBe(true);
  });

  it('a check-in filled in 6 days later repairs the streak', () => {
    const before = habitStreak(habit([DAILY]), checkins(['2027-01-04', '2027-01-06']), '2027-01-07', none);
    const after = habitStreak(habit([DAILY]), checkins(['2027-01-04', '2027-01-05', '2027-01-06']), '2027-01-07', none);
    expect(before.history[1].outcome).toBe('freeze');
    expect(after.history[1].outcome).toBe('hit');
    expect(after.freezes).toBeGreaterThan(before.freezes);
  });
});

describe('habitStreak: weekly habits', () => {
  it('3× a week hits on Wednesday after 3 check-ins', () => {
    const s = habitStreak(habit([THREE_A_WEEK]), checkins(['2027-01-04', '2027-01-05', '2027-01-06']), '2027-01-06', none);
    expect(outcomes(s)).toEqual(['2027-01-04:hit']);
    expect(s).toMatchObject({ streak: 1, unit: 'week' });
    expect(streakLabel(s)).toBe('🔥 1 wk');
  });

  it('a week in progress below its quota is not judged yet', () => {
    const s = habitStreak(habit([THREE_A_WEEK]), checkins(['2027-01-04']), '2027-01-10', none);
    expect(s.history).toEqual([]);
  });

  it('a finished 2/3 week uses a freeze', () => {
    const s = habitStreak(habit([THREE_A_WEEK]), checkins(['2027-01-04', '2027-01-05']), '2027-01-11', none);
    expect(outcomes(s)).toEqual(['2027-01-04:freeze']);
    expect(s).toMatchObject({ streak: 0, freezes: 1 });
  });

  it('a week with 1 day off needs 2', () => {
    const s = habitStreak(habit([THREE_A_WEEK]), checkins(['2027-01-04', '2027-01-05']), '2027-01-11', new Set(['2027-01-08']));
    expect(outcomes(s)).toEqual(['2027-01-04:hit']);
  });

  it('a weekly habit created on Thursday can\'t miss its first week', () => {
    const s = habitStreak(habit([{ from: '2027-01-07', kind: 'weekly', per_week: 3 }]), checkins(['2027-01-07']), '2027-01-11', none);
    expect(outcomes(s)).toEqual(['2027-01-04:skip']);
    expect(s).toMatchObject({ streak: 0, freezes: 2 });
  });

  it('a whole week off is skipped', () => {
    const off = new Set(['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09', '2027-01-10']);
    const s = habitStreak(habit([THREE_A_WEEK]), [], '2027-01-11', off);
    expect(outcomes(s)).toEqual(['2027-01-04:skip']);
  });
});

describe('todayHabit', () => {
  it('a day habit is due on its scheduled days only, and not on a day off', () => {
    expect(todayHabit(habit([MWF]), [], '2027-01-04', none)).toMatchObject({ kind: 'day', due: true, done: false });
    expect(todayHabit(habit([MWF]), [], '2027-01-05', none)).toMatchObject({ due: false });
    expect(todayHabit(habit([DAILY]), [], '2027-01-05', new Set(['2027-01-05']))).toMatchObject({ due: false });
  });

  it('shows the count toward the target', () => {
    expect(todayHabit(habit([DAILY], 8), checkins([['2027-01-04', 3]]), '2027-01-04', none)).toMatchObject({ count: 3, target: 8, done: false, due: true });
  });

  it('a weekly habit is due until its week is met, and stays on Today the day it was checked in', () => {
    const week = checkins(['2027-01-04', '2027-01-05', '2027-01-06']);
    expect(todayHabit(habit([THREE_A_WEEK]), week.slice(0, 2), '2027-01-06', none)).toMatchObject({
      kind: 'week',
      due: true,
      week: { weekStart: '2027-01-04', done: 2, quota: 3 },
    });
    expect(todayHabit(habit([THREE_A_WEEK]), week, '2027-01-06', none)).toMatchObject({ due: true, done: true });
    expect(todayHabit(habit([THREE_A_WEEK]), week, '2027-01-07', none)).toMatchObject({ due: false });
  });

  it('archived, deleted and not-yet-started habits are never due', () => {
    expect(todayHabit(habit([DAILY, { from: '2027-01-05', kind: 'paused' }]), [], '2027-01-05', none)).toMatchObject({ due: false });
    expect(todayHabit(habit([DAILY], 1, { deletedAt: '2027-01-05T09:00:00Z' }), [], '2027-01-05', none)).toBeNull();
    expect(todayHabit(habit([DAILY]), [], '2027-01-03', none)).toBeNull();
  });
});

describe('check-in window', () => {
  const h = habit([{ from: '2027-01-01', kind: 'daily' }]);

  it('allows today and up to 7 days back, from the habit\'s start', () => {
    expect(canCheckIn(h, '2027-01-10', '2027-01-10')).toBe(true);
    expect(canCheckIn(h, '2027-01-03', '2027-01-10')).toBe(true);
    expect(canCheckIn(h, '2027-01-02', '2027-01-10')).toBe(false);
    expect(canCheckIn(h, '2027-01-11', '2027-01-10')).toBe(false);
    expect(canCheckIn(habit([DAILY]), '2027-01-03', '2027-01-05')).toBe(false);
    expect(canCheckIn(habit([DAILY], 1, { deletedAt: '2027-01-05T09:00:00Z' }), '2027-01-05', '2027-01-05')).toBe(false);
    expect(checkinWindow(habit([DAILY]), '2027-01-06')).toEqual(['2027-01-04', '2027-01-05', '2027-01-06']);
    expect(checkinWindow(h, '2027-01-10')).toHaveLength(8);
  });
});

describe('schedules', () => {
  it('normalises like the server (pgTAP: sorted, one per from, invalid entries dropped)', () => {
    expect(
      normaliseSchedules([
        { from: '2027-01-11', kind: 'weekly', per_week: 3 },
        { from: '2027-01-04', kind: 'daily' },
        { from: '2027-01-04', kind: 'weekdays', days: [5, 1, 3, 3, 9] },
        { from: '2027-02-30', kind: 'daily' },
        { from: '2027-01-20', kind: 'sometimes' },
        { from: '2027-01-21', kind: 'weekly', per_week: 8 },
        { from: '2027-01-22', kind: 'weekdays', days: [] },
        'nonsense',
        { from: '2027-01-25', kind: 'paused', days: [1] },
        { from: '2027-01-26', kind: 'paused', resume: { kind: 'weekly', per_week: 2, extra: 1 } },
        { from: '2027-01-27', kind: 'paused', resume: { kind: 'paused' } },
      ]),
    ).toEqual([
      { from: '2027-01-04', kind: 'weekdays', days: [1, 3, 5] },
      { from: '2027-01-11', kind: 'weekly', per_week: 3 },
      { from: '2027-01-25', kind: 'paused' },
      { from: '2027-01-26', kind: 'paused', resume: { kind: 'weekly', per_week: 2 } },
      { from: '2027-01-27', kind: 'paused' },
    ]);
    // Targets (review F2): kept when 1–20, dropped otherwise; never on a paused entry itself.
    expect(
      normaliseSchedules([
        { from: '2027-01-04', kind: 'daily', target: 8 },
        { from: '2027-01-05', kind: 'weekdays', days: [1], target: 21 },
        { from: '2027-01-06', kind: 'weekly', per_week: 2, target: 2.5 },
        { from: '2027-01-07', kind: 'paused', target: 3, resume: { kind: 'daily', target: 3 } },
      ]),
    ).toEqual([
      { from: '2027-01-04', kind: 'daily', target: 8 },
      { from: '2027-01-05', kind: 'weekdays', days: [1] },
      { from: '2027-01-06', kind: 'weekly', per_week: 2 },
      { from: '2027-01-07', kind: 'paused', resume: { kind: 'daily', target: 3 } },
    ]);
    expect(normaliseSchedules([{ from: '2027-01-01', kind: 'never' }])).toBeNull();
    expect(normaliseSchedules('bad')).toBeNull();
  });

  it('picks the entry in force on a day', () => {
    const h = habit([DAILY, { from: '2027-01-08', kind: 'weekly', per_week: 2 }]);
    expect(scheduleOn(h, '2027-01-03')).toBeNull();
    expect(scheduleOn(h, '2027-01-07')).toEqual(DAILY);
    expect(scheduleOn(h, '2027-01-20')?.kind).toBe('weekly');
  });

  it('an edit replaces today\'s entry, and setting the schedule in force changes nothing', () => {
    const h = habit([DAILY]);
    expect(editSchedule(h, { kind: 'daily' }, '2027-01-08')).toBe(h.schedules);
    expect(editSchedule(h, { kind: 'weekly', per_week: 2 }, '2027-01-04')).toEqual([{ from: '2027-01-04', kind: 'weekly', per_week: 2 }]);
  });

  it('archiving pauses from today; bringing back restores the last schedule', () => {
    const h = habit([MWF]);
    const paused = archiveSchedule(h, '2027-01-08');
    const pausedEntry = { from: '2027-01-08', kind: 'paused', resume: { kind: 'weekdays', days: [1, 3, 5] } };
    expect(paused).toEqual([MWF, pausedEntry]);
    expect(archiveSchedule(habit(paused), '2027-01-09')).toEqual(paused);
    expect(unarchiveSchedule(habit(paused), '2027-01-15')).toEqual([MWF, pausedEntry, { from: '2027-01-15', kind: 'weekdays', days: [1, 3, 5] }]);
  });

  it('archiving the day a schedule was set still brings that schedule back', () => {
    const set = editSchedule(habit([DAILY]), { kind: 'weekly', per_week: 3 }, '2027-01-08');
    const paused = archiveSchedule(habit(set), '2027-01-08');
    expect(paused).toEqual([DAILY, { from: '2027-01-08', kind: 'paused', resume: { kind: 'weekly', per_week: 3 } }]);
    expect(unarchiveSchedule(habit(paused), '2027-01-08')).toEqual([DAILY, { from: '2027-01-08', kind: 'weekly', per_week: 3 }]);
  });

  it('labels', () => {
    expect(scheduleLabel({ kind: 'daily' })).toBe('Daily');
    expect(scheduleLabel({ kind: 'weekdays', days: [1, 3, 5] })).toBe('Mon, Wed, Fri');
    expect(scheduleLabel({ kind: 'weekdays', days: [1, 2, 3, 4, 5] })).toBe('Weekdays');
    expect(scheduleLabel({ kind: 'weekly', per_week: 3 })).toBe('3× a week');
    expect(weekStartOf('2027-01-10')).toBe('2027-01-04');
  });
});

describe('habit entities', () => {
  it('the shared check-in id matches the server (sync.habit_checkin_id, pgTAP)', () => {
    expect(habitCheckinId('24000000-0000-4000-8000-000000000001', H, '2027-01-04')).toBe('bf461304-0ad9-4b2e-ba5a-bf70eb464946');
  });

  const change = (entity: Change['entity'], fields: Record<string, unknown>, editedAt: string, source: Change['source'] = 'owner'): Change => ({
    id: `c-${editedAt}`,
    entity,
    row_id: entity === 'habit' ? H : 'k1',
    edited_at: editedAt,
    source,
    fields,
  });

  it('a habit merges like the server: the owner only, invalid values ignored', () => {
    const [row] = overlay(habitEntity, [], [
      change('habit', { name: '  Read  ', schedules: [DAILY], target: 50 }, '2027-01-04T09:00:00Z'),
      change('habit', { name: 'AI', target: 3 }, '2027-01-04T10:00:00Z', 'ai'),
      change('habit', { schedules: 'bad', name: '', target: 8, reminder_time: '21:00' }, '2027-01-04T11:00:00Z'),
    ]);
    expect(row).toMatchObject({ name: 'Read', target: 8, schedules: [DAILY], reminderTime: '21:00', pending: true });
    expect(habitEntity.fromRow({ id: H, name: 'Read', target: 2, reminder_time: '07:30:00', schedules: [DAILY], sort_order: 0, deleted_at: null })).toMatchObject({
      reminderTime: '07:30',
      target: 2,
    });
  });

  it('a check-in keeps the later count, never changes its day, and the AI cannot write it', () => {
    const [row] = overlay(habitCheckinEntity, [], [
      change('habit_checkin', { habit_id: H, day: '2027-01-04', count: 1 }, '2027-01-04T09:00:00Z'),
      change('habit_checkin', { count: 3, day: '2027-01-05' }, '2027-01-04T10:00:00Z'),
      change('habit_checkin', { count: 9 }, '2027-01-04T11:00:00Z', 'ai'),
      change('habit_checkin', { count: 150 }, '2027-01-04T12:00:00Z'),
    ]);
    expect(row).toMatchObject({ habitId: H, day: '2027-01-04', count: 99 });
  });
});
