import {
  actualMinutes,
  elapsedMinutes,
  elapsedSeconds,
  entryMinutes,
  firstKeptEntryDay,
  formatClock,
  isLongRun,
  openTimer,
  parseMinutes,
  runMinutes,
  shortMinutes,
  type TimeEntry,
  timeEntryEntity,
  timeSpent,
} from '@/lib/time-entries';

const entry = (over: Partial<TimeEntry>): TimeEntry => ({
  id: 'e1', taskId: 't1', kind: 'timer', startedAt: '2026-12-21T09:00:00Z', endedAt: null, minutes: null,
  fieldEditedAt: {}, fieldSource: {}, ...over,
});

describe('time entries (S-19)', () => {
  it('a run counts its length, capped at 4 hours, unless the real time was entered; 0 while running', () => {
    expect(runMinutes(entry({ endedAt: '2026-12-21T09:25:00Z' }))).toBe(25);
    expect(runMinutes(entry({ endedAt: '2026-12-21T23:00:00Z' }))).toBe(240);
    expect(runMinutes(entry({ endedAt: '2026-12-21T23:00:00Z', minutes: 300 }))).toBe(300);
    expect(runMinutes(entry({}))).toBe(0);
    expect(runMinutes(entry({ kind: 'answer', minutes: 30 }))).toBe(0);
  });

  it('time so far of a running timer is not capped', () => {
    expect(elapsedMinutes(entry({}), new Date('2026-12-21T23:00:30Z'))).toBe(840);
  });

  it('the open timer is the newest run without an end', () => {
    const old = entry({ id: 'a', startedAt: '2026-12-21T08:00:00Z' });
    const newer = entry({ id: 'b', startedAt: '2026-12-21T09:00:00Z' });
    const closed = entry({ id: 'c', startedAt: '2026-12-21T10:00:00Z', endedAt: '2026-12-21T10:10:00Z' });
    expect(openTimer([old, newer, closed])?.id).toBe('b');
    expect(openTimer([closed])).toBeNull();
  });

  it('time spent adds stopped runs; the actual time is the newest answer, else that total', () => {
    const runs = [
      entry({ id: 'r1', endedAt: '2026-12-21T09:20:00Z' }),
      entry({ id: 'r2', startedAt: '2026-12-21T10:00:00Z', endedAt: '2026-12-21T10:10:00Z' }),
      entry({ id: 'r3', startedAt: '2026-12-21T11:00:00Z' }),
      entry({ id: 'x', taskId: 't2', endedAt: '2026-12-21T12:00:00Z' }),
    ];
    expect(timeSpent('t1', runs)).toBe(30);
    expect(actualMinutes('t1', runs)).toBe(30);
    const answers = [
      entry({ id: 'a1', kind: 'answer', minutes: 60, startedAt: '2026-12-21T12:00:00Z' }),
      entry({ id: 'a2', kind: 'answer', minutes: 45, startedAt: '2026-12-21T13:00:00Z' }),
    ];
    expect(actualMinutes('t1', [...runs, ...answers])).toBe(45);
    expect(actualMinutes('t3', runs)).toBeNull();
  });

  it('minutes are whole numbers in 1–1440, else null', () => {
    expect(entryMinutes(44.6)).toBe(45);
    expect(entryMinutes(0)).toBeNull();
    expect(entryMinutes(1441)).toBeNull();
    expect(entryMinutes('30')).toBeNull();
  });

  it('creates only complete rows, keeps a year plus running timers, and mirrors the server rules', () => {
    expect(timeEntryEntity.create('e', { task_id: 't', kind: 'answer', started_at: '2026-12-21T09:00:00Z' })).toBeNull();
    expect(timeEntryEntity.create('e', { task_id: 't', kind: 'timer' })).toBeNull();
    expect(timeEntryEntity.create('e', { task_id: 't', kind: 'answer', started_at: '2026-12-21T09:00:00Z', minutes: 30 })).toMatchObject({
      kind: 'answer', minutes: 30, endedAt: null,
    });
    const now = new Date('2026-12-21T12:00:00Z');
    expect(firstKeptEntryDay(now)).toBe('2025-12-21');
    expect(timeEntryEntity.fullFetchFilters(now)).toEqual(['started_at.gte.2025-12-21,and(kind.eq.timer,ended_at.is.null)']);
    expect(timeEntryEntity.keep(entry({ startedAt: '2025-01-01T09:00:00Z' }), now)).toBe(true); // still running
    expect(timeEntryEntity.keep(entry({ startedAt: '2025-01-01T09:00:00Z', endedAt: '2025-01-01T10:00:00Z' }), now)).toBe(false);
    // An end before the start becomes the start.
    expect(timeEntryEntity.normalise(entry({ endedAt: '2026-12-21T08:00:00Z' })).endedAt).toBe('2026-12-21T09:00:00Z');
    // Only the owner; an answer never gets an end; a stopped run never runs again.
    const change = { id: 'c', entity: 'time_entry' as const, row_id: 'e1', edited_at: '2026-12-21T10:00:00Z', source: 'owner' as const, fields: {} };
    expect(timeEntryEntity.mayApply!(entry({}), 'ended_at', change, { ended_at: '2026-12-21T10:00:00Z' })).toBe(true);
    expect(timeEntryEntity.mayApply!(entry({}), 'ended_at', { ...change, source: 'ai' }, { ended_at: '2026-12-21T10:00:00Z' })).toBe(false);
    expect(timeEntryEntity.mayApply!(entry({ kind: 'answer', minutes: 5 }), 'ended_at', change, { ended_at: '2026-12-21T10:00:00Z' })).toBe(false);
    expect(timeEntryEntity.mayApply!(entry({ endedAt: '2026-12-21T09:30:00Z' }), 'ended_at', change, { ended_at: null })).toBe(false);
  });

  it('formats a running clock and short minutes', () => {
    expect(formatClock(5)).toBe('0:05');
    expect(formatClock(754)).toBe('12:34');
    expect(formatClock(3723)).toBe('1:02:03');
    expect(formatClock(-3)).toBe('0:00');
    expect(elapsedSeconds(entry({}), new Date('2026-12-21T09:12:34Z'))).toBe(754);
    expect(elapsedSeconds(entry({}), new Date('2026-12-21T08:00:00Z'))).toBe(0);
    expect(shortMinutes(0)).toBe('<1m');
    expect(shortMinutes(25)).toBe('25m');
    expect(shortMinutes(120)).toBe('2h');
    expect(shortMinutes(85)).toBe('1h 25m');
  });

  it('asks before stopping only a run longer than 4 hours', () => {
    expect(isLongRun(entry({}), new Date('2026-12-21T13:00:00Z'))).toBe(false);
    expect(isLongRun(entry({}), new Date('2026-12-21T13:01:00Z'))).toBe(true);
  });

  it('reads typed real times as minutes, 1 to 24 hours', () => {
    expect(parseMinutes('45')).toBe(45);
    expect(parseMinutes(' 45 min ')).toBe(45);
    expect(parseMinutes('2h')).toBe(120);
    expect(parseMinutes('1.5h')).toBe(90);
    expect(parseMinutes('1,5 h')).toBe(90);
    expect(parseMinutes('1h 30m')).toBe(90);
    expect(parseMinutes('1h30')).toBe(90);
    expect(parseMinutes('1h 75m')).toBeNull();
    expect(parseMinutes('0')).toBeNull();
    expect(parseMinutes('25h')).toBeNull();
    expect(parseMinutes('soon')).toBeNull();
    expect(parseMinutes('')).toBeNull();
  });
});
