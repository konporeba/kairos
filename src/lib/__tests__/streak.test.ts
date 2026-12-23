import type { DayPlanResult, TaskSlot } from '@/lib/day-plan';
import { dayPlanEntity, dayPlanId, type DayPlan } from '@/lib/day-plans';
import { type Outcome, planDayEntity, type PlanDay } from '@/lib/plan-days';
import {
  approvalSets,
  closeDay,
  ifClosedLabel,
  outcomeLabel,
  progressLabel,
  dayKind,
  dayProgress,
  nextWorkDay,
  START,
  type StreakState,
  streakNow,
  wrappedUp,
  wrapUpDue,
  wrapUpLists,
} from '@/lib/streak';
import { overlay, type Change } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

// 2027: Mon 4 Jan … Sun 10 Jan, Mon 11 Jan. Device time.
const noon = (day: number) => new Date(2027, 0, day, 12).toISOString();
const MON_FRI = [1, 2, 3, 4, 5];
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
    capturedAt: new Date(2027, 0, 1, 9).toISOString(),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

function plan(planDate: string, over: Partial<DayPlan> = {}): DayPlan {
  return {
    id: `p-${planDate}`,
    planDate,
    taskOrder: [],
    pins: {},
    approvedAt: new Date(2027, 0, 1, 8).toISOString(),
    plannedIds: [],
    q1Ids: [],
    dayOff: false,
    wrappedAt: null,
    wrapMoves: [],
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

/**
 * n planned tasks on `day`, `done` of them completed that day. With `q1`, the first is the Q1
 * task; `q1Open` leaves it open (the done ones are then the next ones).
 */
function dayOf(day: number, n: number, done: number, opts: { q1?: boolean; q1Open?: boolean } = {}) {
  const date = `2027-01-${String(day).padStart(2, '0')}`;
  const first = opts.q1Open ? 1 : 0;
  const tasks = Array.from({ length: n }, (_, i) => task({ completedAt: i >= first && i < first + done ? noon(day) : null }));
  return {
    date,
    tasks,
    plan: plan(date, { plannedIds: tasks.map((t) => t.id), q1Ids: opts.q1 ? [tasks[0].id] : [] }),
  };
}

describe('nextWorkDay', () => {
  it("without settings, Saturday's next work day is Monday", () => {
    expect(nextWorkDay('2027-01-09', MON_FRI)).toBe('2027-01-11');
  });
  it('a work day is its own next work day', () => {
    expect(nextWorkDay('2027-01-06', MON_FRI)).toBe('2027-01-06');
  });
  it("with Tuesday/Thursday work days, Friday's next work day is Tuesday", () => {
    expect(nextWorkDay('2027-01-08', [2, 4])).toBe('2027-01-12');
  });
});

describe('dayProgress', () => {
  it('4 of 5 with the Q1 done hits (80% is inclusive)', () => {
    const d = dayOf(4, 5, 4, { q1: true });
    expect(dayProgress(d)).toEqual({ approved: true, planned: 5, done: 4, q1Planned: 1, q1Done: 1, hits: true });
  });
  it('4 of 5 with the Q1 open does not hit', () => {
    const d = dayOf(5, 5, 4, { q1: true, q1Open: true });
    expect(dayProgress(d)).toMatchObject({ done: 4, q1Done: 0, hits: false });
  });
  it('3 of 5 does not hit', () => {
    expect(dayProgress(dayOf(6, 5, 3)).hits).toBe(false);
  });
  it('a day never approved does not hit', () => {
    const d = dayOf(7, 1, 1);
    expect(dayProgress({ ...d, plan: { ...d.plan, approvedAt: null } })).toMatchObject({ approved: false, hits: false });
    expect(dayProgress({ ...d, plan: null })).toMatchObject({ approved: false, planned: 0, hits: false });
  });
  it('approved with nothing planned hits', () => {
    expect(dayProgress({ date: '2027-01-08', tasks: [], plan: plan('2027-01-08') }).hits).toBe(true);
  });
  it('a deleted task drops out of planned', () => {
    const d = dayOf(12, 2, 1);
    d.tasks[1].deletedAt = noon(12);
    expect(dayProgress(d)).toMatchObject({ planned: 1, done: 1, hits: true });
  });
  it('a task completed the next morning does not count', () => {
    const d = dayOf(13, 1, 0);
    d.tasks[0].completedAt = new Date(2027, 0, 14, 8).toISOString();
    expect(dayProgress(d)).toMatchObject({ done: 0, hits: false });
  });
  it("another day's plan is not this day's", () => {
    const d = dayOf(4, 1, 1);
    expect(dayProgress({ ...d, date: '2027-01-05' })).toMatchObject({ approved: false, planned: 0 });
  });
});

describe('closeDay', () => {
  // The same days as supabase/tests/wrap_up_and_streaks.test.sql, owner 1.
  it('outcomes: Q1 open → freeze, 3/5 → freeze, unapproved → miss, 0 planned → hit, rest, hit on a rest day, off, deleted drops out, done next day → miss', () => {
    const days: { hits: boolean; workDay: boolean; dayOff: boolean }[] = [
      { hits: true, workDay: true, dayOff: false }, // Mon 4: 4/5, Q1 done
      { hits: false, workDay: true, dayOff: false }, // Tue 5: Q1 open
      { hits: false, workDay: true, dayOff: false }, // Wed 6: 3/5
      { hits: false, workDay: true, dayOff: false }, // Thu 7: never approved
      { hits: true, workDay: true, dayOff: false }, // Fri 8: approved, nothing planned
      { hits: false, workDay: false, dayOff: false }, // Sat 9
      { hits: true, workDay: false, dayOff: false }, // Sun 10: 1/1
      { hits: false, workDay: true, dayOff: true }, // Mon 11: day off
      { hits: true, workDay: true, dayOff: false }, // Tue 12: deleted drops out
      { hits: false, workDay: true, dayOff: false }, // Wed 13: done next day
      { hits: true, workDay: true, dayOff: false }, // Thu 14: the 5th hit
    ];
    let state: StreakState = START;
    const got: [Outcome, number, number][] = [];
    for (const day of days) {
      const next = closeDay(state, { hits: day.hits }, day);
      got.push([next.outcome, next.streak, next.freezes]);
      state = next;
    }
    expect(got).toEqual([
      ['hit', 1, 2],
      ['freeze', 1, 1],
      ['freeze', 1, 0],
      ['miss', 0, 0],
      ['hit', 1, 0],
      ['rest', 1, 0],
      ['hit', 2, 0],
      ['off', 2, 0],
      ['hit', 3, 0],
      ['miss', 0, 0],
      ['hit', 1, 1], // the 5th hit earns a freeze back
    ]);
    expect(state.hitsTowardFreeze).toBe(0);
  });

  it('freezes are capped at 2', () => {
    let state: StreakState = START;
    for (let i = 0; i < 5; i++) state = closeDay(state, { hits: true }, { workDay: true, dayOff: false });
    expect(state).toEqual({ outcome: 'hit', streak: 5, freezes: 2, hitsTowardFreeze: 0 });
  });
});

describe('streakNow', () => {
  const day = (over: Partial<PlanDay>): PlanDay => ({
    id: over.day ?? 'x',
    day: '2027-01-04',
    outcome: 'hit',
    approved: true,
    planned: 1,
    done: 1,
    q1Planned: 0,
    q1Done: 0,
    streak: 1,
    freezes: 2,
    hitsTowardFreeze: 1,
    closedAt: noon(5),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  });
  const work = { workDay: true, dayOff: false };
  const progress = (over = {}) => ({ approved: true, planned: 4, done: 2, q1Planned: 1, q1Done: 0, hits: false, ...over });

  it('starts at 0 with 2 freezes', () => {
    expect(streakNow([], progress(), work)).toMatchObject({ streak: 0, freezes: 2, last: null });
  });
  it('reads the newest closed day', () => {
    const got = streakNow([day({ day: '2027-01-04', streak: 1 }), day({ day: '2027-01-05', streak: 7, freezes: 1 })], progress(), work);
    expect(got).toMatchObject({ streak: 7, freezes: 1 });
  });
  it("tells where today stands", () => {
    expect(streakNow([], progress(), work).today).toBe('at-risk');
    expect(streakNow([], progress({ q1Done: 1 }), work).today).toBe('on-track');
    expect(streakNow([], progress({ hits: true }), work).today).toBe('hit');
    expect(streakNow([], progress({ approved: false }), work).today).toBe('unapproved');
    expect(streakNow([], progress(), { workDay: false, dayOff: false }).today).toBe('rest');
    expect(streakNow([], progress(), { workDay: true, dayOff: true }).today).toBe('off');
  });
  it('and what closing it now would give', () => {
    expect(streakNow([day({ freezes: 1 })], progress(), work).ifClosedNow).toBe('freeze');
    expect(streakNow([day({ freezes: 0 })], progress(), work).ifClosedNow).toBe('miss');
  });
  it('a day off counts only on its own plan', () => {
    expect(dayKind('2027-01-11', { workDays: MON_FRI }, plan('2027-01-11', { dayOff: true }))).toEqual({ workDay: true, dayOff: true });
    expect(dayKind('2027-01-12', { workDays: MON_FRI }, plan('2027-01-11', { dayOff: true }))).toEqual({ workDay: true, dayOff: false });
  });
});

describe('wrapUpLists', () => {
  // Friday 8 Jan 2027, 18:00.
  const now = new Date(2027, 0, 8, 18);
  const capturedToday = new Date(2027, 0, 8, 10).toISOString();

  it('lists what moves to the next work day, what stays and what is done', () => {
    const rolled = task({ title: 'rolled over', dueDate: '2027-01-08' });
    const overdue = task({ title: 'overdue', dueDate: '2027-01-07' });
    const undated = task({ title: 'undated, today', capturedAt: capturedToday });
    const started = task({ title: 'started', startDate: '2027-01-06' });
    const waiting = task({ title: 'waiting', dueDate: '2027-01-08', waitingFor: 'Ann' });
    const filler = task({ title: 'undated, older', important: true });
    const done = task({ title: 'done', dueDate: '2027-01-08', completedAt: noon(8) });
    const later = task({ title: 'due Monday', dueDate: '2027-01-11' });

    const got = wrapUpLists([rolled, overdue, undated, started, waiting, filler, done, later], now, MON_FRI);
    expect(got.to).toBe('2027-01-11');
    expect(got.moves.map((m) => [m.task.title, m.kind]).sort()).toEqual([
      ['overdue', 'due'],
      ['rolled over', 'due'],
      ['undated, today', 'start'],
    ]);
    expect(got.stays.map((t) => t.title)).toEqual(['started']);
    expect(got.done.map((t) => t.title)).toEqual(['done']);
  });

  it('moves to tomorrow mid-week', () => {
    expect(wrapUpLists([], new Date(2027, 0, 6, 18), MON_FRI).to).toBe('2027-01-07');
  });

  it('leaves an undated task whose start date the owner cleared (like the carry)', () => {
    const cleared = task({ title: 'start cleared', capturedAt: capturedToday, fieldSource: { start_date: 'owner' } });
    const got = wrapUpLists([cleared], now, MON_FRI);
    expect(got.moves).toEqual([]);
    expect(got.stays.map((t) => t.title)).toEqual(['start cleared']);
  });
});

describe('wrappedUp', () => {
  const stamp = new Date(2027, 0, 8, 18).toISOString();
  const wrapped = (over: Partial<DayPlan> = {}) =>
    plan('2027-01-08', { wrappedAt: stamp, fieldEditedAt: { wrapped_at: stamp }, ...over });

  it('counts the tasks still on their way from this device', () => {
    expect(wrappedUp(wrapped({ wrapMoves: ['a', 'b'] }), [])).toEqual({ count: 2, to: null });
  });

  it("counts synced moves by the wrap-up's own edit stamp, on any device", () => {
    const due = task({ dueDate: '2027-01-11', fieldEditedAt: { due_date: stamp } });
    const start = task({ startDate: '2027-01-11', fieldEditedAt: { start_date: stamp } });
    const movedSince = task({ dueDate: '2027-01-13', fieldEditedAt: { due_date: new Date(2027, 0, 8, 19).toISOString() } });
    const other = task({ dueDate: '2027-01-11' });
    expect(wrappedUp(wrapped(), [due, start, movedSince, other])).toEqual({ count: 2, to: '2027-01-11' });
  });

  it('does not count a task twice while the echo and the refetch cross', () => {
    const due = task({ dueDate: '2027-01-11', fieldEditedAt: { due_date: stamp } });
    expect(wrappedUp(wrapped({ wrapMoves: [due.id] }), [due]).count).toBe(1);
  });
});

describe('approvalSets', () => {
  const slot = (t: Task, fill = false): TaskSlot => ({
    kind: 'task', task: t, start: '09:00', end: '09:30', fixed: false, pinned: false, estimated: true,
    minutes: 30, fill, isNew: false, conflict: false,
  });
  const now = new Date(2027, 0, 8, 8);

  it('adds slotted tasks and their Q1 ones; keeps a task moved out; leaves fillers and overflow out', () => {
    const q1 = task({ important: true, urgent: true, dueDate: '2027-01-08' });
    const plain = task({ dueDate: '2027-01-08' });
    const filler = task({ important: true });
    const movedOut = 'gone-to-tomorrow';
    const result: Pick<DayPlanResult, 'date' | 'slots'> = { date: '2027-01-08', slots: [slot(q1), slot(plain), slot(filler, true)] };
    const stored = plan('2027-01-08', { plannedIds: [movedOut], q1Ids: [] });
    expect(approvalSets(result, now, stored)).toEqual({ planned_ids: [movedOut, q1.id, plain.id], q1_ids: [q1.id] });
  });

  it('keeps the quadrant a task was approved in: one that became Q1 later does not join the Q1 set', () => {
    const nowQ1 = task({ important: true, urgent: true, dueDate: '2027-01-08' });
    const stored = plan('2027-01-08', { plannedIds: [nowQ1.id], q1Ids: [] });
    expect(approvalSets({ date: '2027-01-08', slots: [slot(nowQ1)] }, now, stored)).toEqual({
      planned_ids: [nowQ1.id],
      q1_ids: [],
    });
  });

  it("ignores another day's stored plan", () => {
    const t = task({ dueDate: '2027-01-08' });
    const got = approvalSets({ date: '2027-01-08', slots: [slot(t)] }, now, plan('2027-01-07', { plannedIds: ['old'] }));
    expect(got.planned_ids).toEqual([t.id]);
  });
});

describe('synced data', () => {
  const OWNER = 'a0000000-0000-4000-8000-000000000001';
  const T1 = 'd1000000-0000-4000-8000-000000000001';
  const T2 = 'd1000000-0000-4000-8000-000000000002';
  const change = (fields: Record<string, unknown>, at: string): Change => ({
    id: `c-${at}`, entity: 'day_plan', row_id: dayPlanId(OWNER, '2027-01-08'), edited_at: at, source: 'owner', fields,
  });

  it('day plan sets always apply, wrapped_at is set once, and wrap_moves comes with it', () => {
    const [p] = overlay(dayPlanEntity, [], [
      change({ plan_date: '2027-01-08', planned_ids: [T1], approved_at: '2027-01-08T08:00:00Z' }, '2027-01-08T08:00:00Z'),
      change({ planned_ids: [T1, T2], q1_ids: [T2] }, '2027-01-08T07:00:00Z'), // older edit: still applies
      change({ wrapped_at: '2027-01-08T17:00:00Z', wrap_moves: [T1] }, '2027-01-08T17:00:00Z'),
      change({ wrapped_at: '2027-01-08T18:00:00Z', wrap_moves: [T2] }, '2027-01-08T18:00:00Z'),
    ]);
    expect(p).toMatchObject({ plannedIds: [T1, T2], q1Ids: [T2], wrappedAt: '2027-01-08T17:00:00Z', wrapMoves: [T1], dayOff: false });
  });

  it('a stored day plan reads the S-22 columns', () => {
    const row = dayPlanEntity.fromRow({
      id: 'x', plan_date: '2027-01-08', task_order: [], pins: {}, approved_at: null,
      planned_ids: [T1], q1_ids: [], day_off: true, wrapped_at: '2027-01-08T17:00:00Z',
    });
    expect(row).toMatchObject({ plannedIds: [T1], q1Ids: [], dayOff: true, wrappedAt: '2027-01-08T17:00:00Z', wrapMoves: [] });
  });

  it('plan days map from the server and are read-only', () => {
    const row = planDayEntity.fromRow({
      id: 'x', day: '2027-01-08', outcome: 'freeze', approved: true, planned: 5, done: 3, q1_planned: 1, q1_done: 1,
      streak: 4, freezes: 1, hits_toward_freeze: 2, closed_at: '2027-01-09T00:10:00Z',
    });
    expect(row).toMatchObject({ day: '2027-01-08', outcome: 'freeze', planned: 5, done: 3, q1Planned: 1, streak: 4, freezes: 1, hitsTowardFreeze: 2 });
    expect(planDayEntity.create('x', { day: '2027-01-08' })).toBeNull();
    expect(planDayEntity.keep(row, new Date(2030, 0, 1))).toBe(true);
  });
});

describe('labels and timing', () => {
  const work = { workDay: true, dayOff: false };
  it('the wrap-up appears an hour before work end, on work days not off', () => {
    expect(wrapUpDue(new Date(2027, 0, 8, 15, 59), '17:00', work)).toBe(false);
    expect(wrapUpDue(new Date(2027, 0, 8, 16, 0), '17:00', work)).toBe(true);
    expect(wrapUpDue(new Date(2027, 0, 8, 23, 59), '17:00', work)).toBe(true);
    expect(wrapUpDue(new Date(2027, 0, 9, 18), '17:00', { workDay: false, dayOff: false })).toBe(false);
    expect(wrapUpDue(new Date(2027, 0, 8, 18), '17:00', { workDay: true, dayOff: true })).toBe(false);
  });
  it('progress reads Q1 first, and leaves it out when there is none', () => {
    expect(progressLabel({ planned: 8, done: 6, q1Planned: 3, q1Done: 2 })).toBe('Q1 2/3 · 6/8 planned');
    expect(progressLabel({ planned: 2, done: 0, q1Planned: 0, q1Done: 0 })).toBe('0/2 planned');
  });
  it('says what closing today would mean', () => {
    const p = { approved: true, planned: 8, done: 5, q1Planned: 1, q1Done: 0, hits: false };
    expect(ifClosedLabel({ today: 'at-risk', progress: p, ifClosedNow: 'freeze', freezes: 2 })).toBe(
      'Misses: 1 Q1 task open · 5/8 done. Uses a freeze (1 left).',
    );
    expect(ifClosedLabel({ today: 'unapproved', progress: { ...p, approved: false }, ifClosedNow: 'miss', freezes: 0 })).toBe(
      'Misses: No approved plan today. Ends the streak.',
    );
    expect(ifClosedLabel({ today: 'hit', progress: { ...p, hits: true }, ifClosedNow: 'hit', freezes: 0 })).toBe('Hits the plan.');
    expect(outcomeLabel('freeze')).toBe('❄ Freeze used');
  });
});
