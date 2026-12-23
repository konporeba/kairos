import type { PlanDay } from '@/lib/plan-days';
import { canonicalJson, isStale, takeawayFor, takeawayFromRow, takeawayInputs } from '@/lib/report-takeaways';
import {
  columnLabel,
  completionLine,
  defaultPeriod,
  estimateAccuracy,
  estimatesLine,
  estimatesNote,
  parseReportSummary,
  periodLabel,
  plannedLine,
  plannedVsDone,
  postponesLine,
  promisesLine,
  reportPeriods,
  sourceSplit,
  type SummaryPeriod,
  topRows,
} from '@/lib/reports';
import type { Task } from '@/lib/tasks';
import type { TimeEntry } from '@/lib/time-entries';

let seq = 0;
function task(over: Partial<Task> = {}): Task {
  seq += 1;
  return {
    id: `t${String(seq).padStart(3, '0')}`,
    title: `task ${seq}`,
    rawInput: `task ${seq}`,
    dueDate: null,
    dueTime: null,
    important: null,
    urgent: null,
    startDate: null,
    startTime: null,
    durationMinutes: null,
    listId: null,
    tagIds: [],
    parentId: null,
    checklist: [],
    keywords: [],
    completedAt: null,
    deletedAt: null,
    boardStatus: 'todo',
    reminders: [],
    repeatRule: null,
    repeatFrom: 'due',
    repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
    capturedAt: new Date(2026, 11, 1, 9, seq).toISOString(),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

let entrySeq = 0;
const answer = (taskId: string, minutes: number): TimeEntry => ({
  id: `e${++entrySeq}`, taskId, kind: 'answer', startedAt: '2026-12-10T12:00:00Z', endedAt: null, minutes,
  fieldEditedAt: {}, fieldSource: {},
});

function planDay(day: string, over: Partial<PlanDay> = {}): PlanDay {
  return {
    id: `d-${day}`, day, outcome: 'hit', approved: true, planned: 5, done: 4, q1Planned: 1, q1Done: 1,
    streak: 1, freezes: 0, hitsTowardFreeze: 0, closedAt: `${day}T23:30:00Z`, fieldEditedAt: {}, fieldSource: {},
    ...over,
  };
}

describe('reportPeriods', () => {
  it('weeks: eight Monday–Sunday weeks ending with this one', () => {
    // Wednesday 6 Jan 2027: this week starts Mon 4 Jan, after a week that spans two months.
    const weeks = reportPeriods('week', '2027-01-06');
    expect(weeks).toHaveLength(8);
    expect(weeks.at(-1)).toEqual({ start: '2027-01-04', end: '2027-01-10', current: true });
    expect(weeks.at(-2)).toEqual({ start: '2026-12-28', end: '2027-01-03', current: false });
    expect(weeks[0].start).toBe('2026-11-16');
    expect(weeks.filter((w) => w.current)).toHaveLength(1);
  });

  it('a Monday and a Sunday belong to the week they are in', () => {
    expect(reportPeriods('week', '2027-01-04').at(-1)?.start).toBe('2027-01-04');
    expect(reportPeriods('week', '2027-01-10').at(-1)).toMatchObject({ start: '2027-01-04', end: '2027-01-10' });
  });

  it('months: six calendar months ending with this one, across a year end', () => {
    const months = reportPeriods('month', '2027-02-15');
    expect(months.map((m) => [m.start, m.end])).toEqual([
      ['2026-09-01', '2026-09-30'],
      ['2026-10-01', '2026-10-31'],
      ['2026-11-01', '2026-11-30'],
      ['2026-12-01', '2026-12-31'],
      ['2027-01-01', '2027-01-31'],
      ['2027-02-01', '2027-02-28'],
    ]);
    expect(months.at(-1)?.current).toBe(true);
  });

  it('chooses the last full period by default', () => {
    expect(defaultPeriod(reportPeriods('week', '2027-01-06'))).toBe(6);
  });
});

describe('plannedVsDone', () => {
  // Week of Mon 28 Dec 2026; today is Mon 4 Jan, so the whole week is closed.
  const week = [{ start: '2026-12-28', end: '2027-01-03', current: false }];

  it('counts done over planned on approved hit or missed days, and lists the rest', () => {
    const days = [
      planDay('2026-12-28', { planned: 10, done: 9 }),
      planDay('2026-12-29', { outcome: 'miss', planned: 10, done: 4 }),
      planDay('2026-12-30', { outcome: 'freeze', planned: 10, done: 0 }),
      planDay('2026-12-31', { outcome: 'off', planned: 0, done: 0, approved: false }),
      // A missed day without an approved plan: unplanned, not in the share.
      planDay('2027-01-01', { outcome: 'miss', approved: false, planned: 0, done: 0 }),
      planDay('2027-01-02', { outcome: 'rest', approved: false }),
      // 3 Jan has no closed row: unplanned.
    ];
    expect(plannedVsDone(week, days, '2027-01-04')).toEqual([
      { planned: 20, done: 13, share: 0.65, hit: 1, missed: 1, rest: 1, freeze: 1, off: 1, unplanned: 2 },
    ]);
  });

  it('a week of rest days has no share, not a bad one', () => {
    const days = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].map((d) =>
      planDay(d, { outcome: 'rest', approved: false }),
    );
    expect(plannedVsDone(week, days, '2027-01-04')[0]).toMatchObject({ share: null, rest: 7, planned: 0 });
  });

  it('leaves out today and the days before the first closed day', () => {
    const days = [planDay('2026-12-30', { planned: 4, done: 4 }), planDay('2026-12-31', { planned: 2, done: 1 })];
    // Today is 31 Dec: it is not closed yet, so only the 30th counts; 28th and 29th predate the app.
    expect(plannedVsDone(week, days, '2026-12-31')[0]).toEqual({
      planned: 4, done: 4, share: 1, hit: 1, missed: 0, rest: 0, freeze: 0, off: 0, unplanned: 0,
    });
    expect(plannedVsDone(week, [], '2027-01-04')[0]).toMatchObject({ share: null, unplanned: 0 });
  });
});

describe('estimateAccuracy', () => {
  // Two weeks of December 2026, device-local.
  const periods = [
    { start: '2026-12-07', end: '2026-12-13', current: false },
    { start: '2026-12-14', end: '2026-12-20', current: true },
  ];
  const doneOn = (day: number, estimate: number, source: 'owner' | 'learned' | 'default', over: Partial<Task> = {}) =>
    task({
      completedAt: new Date(2026, 11, day, 15, 0).toISOString(),
      completedEstimateMinutes: estimate,
      completedEstimateSource: source,
      ...over,
    });

  it('counts within 25% (exactly 25% over included), the median ratio and the split by source', () => {
    const a = doneOn(8, 40, 'owner'); // 50: exactly 25% over, within
    const b = doneOn(9, 60, 'learned'); // 90: 1.5×, not within
    const c = doneOn(15, 30, 'default'); // 30: within
    const d = doneOn(16, 20, 'owner'); // 20: within
    const e = doneOn(17, 100, 'owner'); // 70: 30% under, not within
    const tasks = [a, b, c, d, e];
    const entries = [answer(a.id, 50), answer(b.id, 90), answer(c.id, 30), answer(d.id, 20), answer(e.id, 70)];
    const r = estimateAccuracy(periods, tasks, entries);
    expect(r.periods).toEqual([
      { samples: 2, within: 1, ratio: 1.375 }, // even count: the mean of 1.25 and 1.5
      { samples: 3, within: 2, ratio: 1 },
    ]);
    expect(r.total).toMatchObject({ samples: 5, within: 3, ratio: 1, enough: true });
    expect(r.total.bySource).toEqual({
      owner: { samples: 3, within: 2 },
      learned: { samples: 1, within: 0 },
      default: { samples: 1, within: 1 },
    });
  });

  it('needs 5 samples, and leaves out tasks without a snapshot, time, or a live parent', () => {
    const parent = task();
    const timed = [doneOn(15, 30, 'owner'), doneOn(15, 30, 'owner')];
    const noSnapshot = task({ completedAt: new Date(2026, 11, 15, 15).toISOString() });
    const noTime = doneOn(15, 30, 'owner');
    const sub = doneOn(15, 30, 'owner', { parentId: parent.id });
    const reopened = doneOn(15, 30, 'owner', { completedAt: null });
    // A parent the device no longer holds still counts as live; a deleted one does not; nor itself.
    const orphanOfPruned = doneOn(15, 30, 'owner', { parentId: 'not-on-device' });
    const goneParent = task({ deletedAt: '2026-12-10T10:00:00Z' });
    const ofDeleted = doneOn(16, 30, 'owner', { parentId: goneParent.id });
    const selfParent = doneOn(16, 30, 'owner');
    selfParent.parentId = selfParent.id;
    const outside = doneOn(2, 30, 'owner');
    const tasks = [parent, ...timed, noSnapshot, noTime, sub, reopened, outside, orphanOfPruned, goneParent, ofDeleted, selfParent];
    const entries = [...timed, noSnapshot, sub, reopened, outside, orphanOfPruned, ofDeleted, selfParent].map((t) => answer(t.id, 30));
    const r = estimateAccuracy(periods, tasks, entries);
    // The two timed tasks, the subtask of a deleted parent and the self-parent.
    expect(r.total).toMatchObject({ samples: 4, within: 4, enough: false });
    expect(r.periods[0]).toEqual({ samples: 0, within: 0, ratio: null });
  });
});

describe('topRows', () => {
  const row = (name: string, completed: number, postponed: number) => ({ id: name, name, completed, postponed });

  it('shows the top 5 by done, then postponed, ties in the given order, and sums the rest', () => {
    const rows = [row('a', 1, 0), row('b', 3, 0), row('c', 3, 2), row('d', 1, 0), row('e', 0, 4), row('f', 1, 1), row('g', 0, 1)];
    const { shown, rest, other } = topRows(rows);
    expect(shown.map((r) => r.name)).toEqual(['c', 'b', 'f', 'a', 'd']);
    expect(rest.map((r) => r.name)).toEqual(['e', 'g']);
    expect(other).toEqual({ count: 2, completed: 0, postponed: 5 });
  });

  it('has no "Other" with five rows or fewer', () => {
    expect(topRows([row('a', 1, 0)]).other).toEqual({ count: 0, completed: 0, postponed: 0 });
  });
});

describe('parseReportSummary', () => {
  it('reads the server\'s answer, filling gaps with zeros', () => {
    const parsed = parseReportSummary({
      range: 'week',
      today: '2027-01-06',
      periods: [
        {
          start: '2027-01-04', end: '2027-01-10', current: true, completed: 3,
          postpones: { count: 2, days: 3, owner: 1, auto: 1, top: [{ taskId: 't1', title: 'Report', count: 2, days: 3 }] },
          promises: { due: 1, kept: 1 },
          lists: [{ id: null, name: 'Inbox', completed: 3, postponed: 2 }],
        },
      ],
    });
    expect(parsed?.periods[0]).toMatchObject({
      completed: 3,
      postpones: { count: 2, top: [{ title: 'Report' }] },
      lists: [{ id: null, name: 'Inbox' }],
      projects: [],
    });
  });

  it('is null for anything else', () => {
    expect(parseReportSummary(null)).toBeNull();
    expect(parseReportSummary({ range: 'day', today: '2027-01-06', periods: [] })).toBeNull();
  });
});

describe('words', () => {
  it('names periods', () => {
    expect(columnLabel('week', { start: '2027-01-04' })).toBe('4 Jan');
    expect(columnLabel('month', { start: '2027-01-01' })).toBe('Jan');
    expect(periodLabel('week', { start: '2027-01-04' })).toBe('Week of 4 Jan');
    expect(periodLabel('month', { start: '2026-12-01' })).toBe('Dec 2026');
  });

  it('compares completion with the period before', () => {
    expect(completionLine('week', [9, 12], 1, false)).toBe('12 done · 3 more than the week before');
    expect(completionLine('month', [9, 7], 1, true)).toBe('7 done so far · 2 fewer than the month before');
    expect(completionLine('week', [4, 4], 1, false)).toBe('4 done · same as the week before');
    expect(completionLine('week', [4], 0, false)).toBe('4 done');
  });

  it('describes planned vs done', () => {
    expect(
      plannedLine({ planned: 40, done: 31, share: 31 / 40, hit: 3, missed: 1, rest: 1, freeze: 0, off: 0, unplanned: 2 }),
    ).toBe('31 of 40 planned (78%) · plan hit 3 days, missed 1 · 1 rest day, 2 without a plan');
    expect(plannedLine({ planned: 0, done: 0, share: null, hit: 0, missed: 0, rest: 2, freeze: 1, off: 1, unplanned: 0 })).toBe(
      'No approved plans · 2 rest days, 1 freeze, 1 day off',
    );
  });

  it('describes postpones, estimates and shared dates', () => {
    expect(postponesLine({ count: 7, days: 12, owner: 2, auto: 5, top: [] })).toBe('7 postpones, 12 days slipped · 5 automatic');
    expect(postponesLine({ count: 1, days: 1, owner: 1, auto: 0, top: [] })).toBe('1 postpone, 1 day slipped');
    expect(postponesLine({ count: 0, days: 0, owner: 0, auto: 0, top: [] })).toBe('No postpones');
    expect(estimatesLine({ samples: 11, within: 8, ratio: 1.26 }, 'week')).toBe('8 of 11 within 25% · tasks take 1.3× the estimate');
    expect(estimatesLine({ samples: 0, within: 0, ratio: null }, 'month')).toBe('No timed tasks this month');
    const bySource = { owner: { samples: 6, within: 5 }, learned: { samples: 3, within: 2 }, default: { samples: 0, within: 0 } };
    expect(sourceSplit(bySource)).toBe('Yours 5/6 · Learned 2/3');
    expect(estimatesNote({ samples: 3, within: 2, ratio: 1, bySource, enough: false })).toBe('Needs 5 timed tasks — 3 so far');
    expect(estimatesNote({ samples: 5, within: 2, ratio: 1, bySource, enough: true })).toBeNull();
    expect(promisesLine({ due: 5, kept: 4 })).toBe('Shared dates kept: 4 of 5');
    expect(promisesLine({ due: 0, kept: 0 })).toBe('No shared dates due');
  });
});

describe('takeaways', () => {
  const weeks = [
    { start: '2026-12-28', end: '2027-01-03', current: false },
    { start: '2027-01-04', end: '2027-01-10', current: true },
  ];
  const empty = { planned: 0, done: 0, share: null, hit: 0, missed: 0, rest: 0, freeze: 0, off: 0, unplanned: 0 };
  const noAccuracy = estimateAccuracy(weeks, [], []);
  const serverPeriod = (over: Partial<SummaryPeriod> = {}): SummaryPeriod => ({
    ...weeks[0], completed: 0, postpones: { count: 0, days: 0, owner: 0, auto: 0, top: [] }, promises: { due: 0, kept: 0 }, lists: [], projects: [],
    ...over,
  });

  it('sends only sections with data, with the chosen period and names', () => {
    const server = [
      serverPeriod({ completed: 4, lists: [{ id: null, name: 'Inbox', completed: 4, postponed: 0 }] }),
      serverPeriod({ ...weeks[1], completed: 2 }),
    ];
    const inputs = takeawayInputs({ range: 'week', periods: weeks, at: 0, server, planned: [empty, empty], accuracy: noAccuracy });
    expect(Object.keys(inputs).sort()).toEqual(['breakdown', 'completion']);
    expect(inputs.completion).toEqual({
      range: 'week',
      chosen: 'Week of 28 Dec',
      periods: [
        { period: '28 Dec', completed: 4 },
        { period: '4 Jan (so far)', completed: 2 },
      ],
    });
    expect(inputs.breakdown).toMatchObject({ lists: { top: [{ name: 'Inbox', done: 4, postponed: 0 }] }, projects: { top: [] } });
  });

  it('offline: only planned vs done, which the device works out', () => {
    const planned = [{ ...empty, planned: 4, done: 3, share: 0.75, hit: 1 }, empty];
    const inputs = takeawayInputs({ range: 'week', periods: weeks, at: 0, server: null, planned, accuracy: noAccuracy });
    expect(Object.keys(inputs)).toEqual(['planned']);
  });

  it('a line is stale when a number changed, not when keys moved', () => {
    const stored = { inputs: { range: 'week', periods: [{ period: '28 Dec', completed: 4 }] } };
    expect(isStale(stored, { periods: [{ completed: 4, period: '28 Dec' }], range: 'week' })).toBe(false);
    expect(isStale(stored, { range: 'week', periods: [{ period: '28 Dec', completed: 5 }] })).toBe(true);
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}');
  });

  it('maps stored lines to their range and section, newest first', () => {
    const line = (id: string, range: 'week' | 'month', section: 'completion' | 'planned', writtenAt: string) =>
      takeawayFromRow({ id, range, section, text: id, inputs: {}, model: 'm', written_at: writtenAt });
    const rows = [
      line('old', 'week', 'completion', '2027-01-04T10:00:00Z'),
      line('new', 'week', 'completion', '2027-01-05T10:00:00Z'),
      line('month', 'month', 'completion', '2027-01-06T10:00:00Z'),
      line('plan', 'week', 'planned', '2027-01-06T10:00:00Z'),
    ];
    expect(takeawayFor(rows, 'week', 'completion')?.text).toBe('new');
    expect(takeawayFor(rows, 'month', 'completion')?.text).toBe('month');
    expect(takeawayFor(rows, 'month', 'planned')).toBeNull();
  });
});
