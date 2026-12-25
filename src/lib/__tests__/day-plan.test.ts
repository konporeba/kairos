import {
  buildDayPlan,
  canMove,
  dayIsOver,
  DEFAULT_TASK_MINUTES,
  type DayPlanResult,
  estimateInForce,
  fixedTimeOn,
  movedOrder,
  needsApproval,
  plannedOrder,
  type TaskSlot,
  taskLength,
  usableHours,
} from '@/lib/day-plan';
import type { Estimate } from '@/lib/estimates';
import type { DayPlan } from '@/lib/day-plans';
import type { Meeting } from '@/lib/meetings';
import { DEFAULT_HOURS } from '@/lib/settings';
import type { Task } from '@/lib/tasks';

// Friday 18 Dec 2026, device time.
const TODAY = '2026-12-18';
const at = (h: number, m = 0) => new Date(2026, 11, 18, h, m);
let seq = 0;

function task(over: Partial<Task> = {}): Task {
  seq += 1;
  return {
    id: `t${String(seq).padStart(3, '0')}`,
    title: `task ${seq}`,
    rawInput: `task ${seq}`,
    dueDate: TODAY,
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
    capturedAt: new Date(2026, 11, 17, 9, seq).toISOString(),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

function meeting(startsAt: string, endsAt: string, over: Partial<Meeting> = {}): Meeting {
  seq += 1;
  return {
    id: `m${seq}`,
    planDate: TODAY,
    startsAt,
    endsAt,
    title: `meeting ${seq}`,
    source: 'owner',
    deletedAt: null,
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

type Hours = { workStart: string; workEnd: string; bestStart: string; bestEnd: string };
const plan = (
  tasks: Task[],
  meetings: Meeting[] = [],
  now = at(7, 0),
  settings: Hours = DEFAULT_HOURS,
  dayPlan: DayPlan | null = null,
) => buildDayPlan({ tasks, meetings, settings, plan: dayPlan, now });

const taskSlots = (r: DayPlanResult) => r.slots.filter((s): s is TaskSlot => s.kind === 'task');
const when = (r: DayPlanResult) => taskSlots(r).map((s) => `${s.task.title} ${s.start}-${s.end}`);

// Q1 = important + urgent; Q2 = important; Q3 = urgent; Q4 = neither (explicitly not urgent).
const q1 = (over: Partial<Task> = {}) => task({ important: true, urgent: true, ...over });
const q2 = (over: Partial<Task> = {}) => task({ important: true, urgent: false, ...over });
const q3 = (over: Partial<Task> = {}) => task({ important: false, urgent: true, ...over });
const q4 = (over: Partial<Task> = {}) => task({ important: false, urgent: false, ...over });

beforeEach(() => {
  seq = 0;
});

describe('estimateInForce (S-26)', () => {
  const learned: Estimate = { minutes: 50, low: 40, high: 60, count: 3, basis: { kind: 'list', label: 'l1' } };

  it('is the owner\'s length, else the learned estimate, else the default', () => {
    expect(estimateInForce(task({ durationMinutes: 45 }), learned)).toEqual({ minutes: 45, source: 'owner' });
    expect(estimateInForce(task(), learned)).toEqual({ minutes: 50, source: 'learned' });
    expect(estimateInForce(task(), null)).toEqual({ minutes: DEFAULT_TASK_MINUTES, source: 'default' });
    expect(estimateInForce(task({ durationMinutes: 0 }))).toEqual({ minutes: 30, source: 'default' });
  });

  it('taskLength answers as before', () => {
    expect(taskLength(task({ durationMinutes: 45 }), learned)).toEqual({ minutes: 45, estimated: false, learned: false });
    expect(taskLength(task(), learned)).toEqual({ minutes: 50, estimated: true, learned: true });
    expect(taskLength(task())).toEqual({ minutes: 30, estimated: true, learned: false });
  });
});

describe('buildDayPlan', () => {
  it('never plans a waiting task; it is back after Back to me (S-11)', () => {
    const waiting = q1({ title: 'waiting', durationMinutes: 60, waitingFor: 'Anna', followUpOn: '2026-12-01' });
    const mine = q1({ title: 'mine', durationMinutes: 60 });
    expect(when(plan([waiting, mine]))).toEqual(['mine 08:00-09:00']);
    expect(when(plan([{ ...waiting, waitingFor: null, followUpOn: null }, mine]))).toHaveLength(2);
  });

  it('places tasks in free time around meetings, from the start of the work day', () => {
    const a = q1({ title: 'a', durationMinutes: 60 });
    const b = q1({ title: 'b', durationMinutes: 60 });
    const r = plan([a, b], [meeting('09:00', '10:00')]);
    expect(when(r)).toEqual(['a 08:00-09:00', 'b 10:00-11:00']);
    expect(r.slots.map((s) => s.kind)).toEqual(['task', 'meeting', 'task']);
  });

  it('a task does not split: it waits for a gap long enough', () => {
    const big = q1({ title: 'big', durationMinutes: 90 });
    const r = plan([big], [meeting('09:00', '10:00')]);
    expect(when(r)).toEqual(['big 10:00-11:30']);
  });

  it('a task without a duration counts as 30 minutes and is marked estimated', () => {
    const r = plan([q1({ title: 'a' })]);
    expect(DEFAULT_TASK_MINUTES).toBe(30);
    expect(taskSlots(r)[0]).toMatchObject({ start: '08:00', end: '08:30', estimated: true });
  });

  it('orders Q1, then Q2 (in best hours), then Q3, then Q4; ties keep Today order', () => {
    const tasks = [
      q4({ title: 'q4' }),
      q3({ title: 'q3' }),
      q2({ title: 'q2' }),
      q1({ title: 'q1a' }),
      q1({ title: 'q1b' }),
    ];
    expect(when(plan(tasks))).toEqual([
      'q1a 08:00-08:30',
      'q1b 08:30-09:00',
      'q2 09:00-09:30',
      'q3 09:30-10:00',
      'q4 10:00-10:30',
    ]);
  });

  it('puts Q2 work in the best hours even when an earlier gap is free', () => {
    const settings = { ...DEFAULT_HOURS, bestStart: '13:00', bestEnd: '15:00' };
    const r = plan([q2({ title: 'deep' }), q3({ title: 'call' })], [], at(7), settings);
    expect(when(r)).toEqual(['call 08:00-08:30', 'deep 13:00-13:30']);
  });

  it('keeps a task with its own start time at that time, marking a clash with a meeting', () => {
    const fixed = q4({ title: 'dentist', startDate: TODAY, startTime: '09:30', durationMinutes: 60 });
    const r = plan([fixed, q1({ title: 'a' })], [meeting('09:00', '10:00')]);
    expect(taskSlots(r).find((s) => s.task.title === 'dentist')).toMatchObject({
      start: '09:30',
      end: '10:30',
      fixed: true,
      conflict: true,
    });
    expect(when(r)).toContain('a 08:00-08:30');
  });

  it('keeps a task due at a time at that time, as TickTick does (not as a deadline)', () => {
    const r = plan([
      q1({ title: 'q1', durationMinutes: 60 }),
      q4({ title: 'dentist', dueTime: '09:00', durationMinutes: 60 }),
    ]);
    expect(when(r)).toEqual(['q1 08:00-09:00', 'dentist 09:00-10:00']);
    expect(r.slots.find((s) => s.kind === 'task' && s.task.title === 'dentist')).toMatchObject({ fixed: true });
  });

  it('ends a task that started on an earlier day by its due time', () => {
    const r = plan([
      q1({ title: 'q1', durationMinutes: 60 }),
      q4({ title: 'report', startDate: '2026-12-13', dueTime: '09:00', durationMinutes: 60 }),
    ]);
    expect(when(r)).toEqual(['report 08:00-09:00', 'q1 09:00-10:00']);
  });

  it('plans only from now on when opened later in the day', () => {
    const r = plan([q1({ title: 'a' })], [meeting('09:00', '10:00')], at(14, 5));
    expect(when(r)).toEqual(['a 14:05-14:35']);
    expect(r.slots[0]).toMatchObject({ kind: 'meeting', start: '09:00' }); // past meetings still show
  });

  it('lists what does not fit, lowest priority last out; after the work day everything open', () => {
    const tasks = [
      q1({ title: 'a', durationMinutes: 240 }),
      q2({ title: 'b', durationMinutes: 240 }),
      q3({ title: 'c', durationMinutes: 120 }),
    ];
    const r = plan(tasks);
    expect(when(r)).toEqual(['a 08:00-12:00', 'b 12:00-16:00']);
    expect(r.overflow.map((t) => t.title)).toEqual(['c']);
    expect(r.freeMinutes).toBe(60);

    const late = plan([q1({ title: 'x' })], [], at(17, 30));
    expect(dayIsOver(late, at(17, 30))).toBe(true);
    expect(dayIsOver(r, at(7))).toBe(false);
    expect(taskSlots(late)).toEqual([]);
    expect(late.overflow.map((t) => t.title)).toEqual(['x']);
  });

  it('shows tasks completed today as done, not in a slot', () => {
    const finished = q1({ title: 'done', completedAt: at(8, 15).toISOString() });
    const r = plan([finished, q1({ title: 'open' })], [], at(8, 20));
    expect(r.done.map((t) => t.title)).toEqual(['done']);
    expect(when(r)).toEqual(['open 08:20-08:50']);
  });

  it('completing a task re-flows the rest earlier', () => {
    const a = q1({ title: 'a', durationMinutes: 60 });
    const b = q1({ title: 'b', durationMinutes: 60 });
    expect(when(plan([a, b], [], at(8)))).toEqual(['a 08:00-09:00', 'b 09:00-10:00']);
    expect(when(plan([{ ...a, completedAt: at(8, 20).toISOString() }, b], [], at(8, 20)))).toEqual(['b 08:20-09:20']);
  });

  it('fills free best hours with undated important tasks, oldest first, and only there', () => {
    const today = q1({ title: 'today' });
    const old = q2({ title: 'old', dueDate: null, capturedAt: new Date(2026, 11, 1).toISOString() });
    const newer = q2({
      title: 'newer',
      dueDate: null,
      capturedAt: new Date(2026, 11, 10).toISOString(),
      durationMinutes: 180,
    });
    const notImportant = q4({ title: 'meh', dueDate: null, capturedAt: new Date(2026, 11, 1).toISOString() });
    const sub = q2({ title: 'sub', dueDate: null, parentId: 'x', capturedAt: new Date(2026, 11, 1).toISOString() });
    const r = plan([today, newer, old, notImportant, sub]);
    expect(when(r)).toEqual(['today 08:00-08:30', 'old 08:30-09:00']); // newer (3 h) no longer fits 09:00-11:00
    expect(taskSlots(r)[1]).toMatchObject({ fill: true });
    expect(canMove(taskSlots(r)[1])).toBe(false);
  });

  it('never fills best hours with a waiting task (S-11)', () => {
    const today = q1({ title: 'today' });
    const waiting = q2({ title: 'owed', dueDate: null, waitingFor: 'Anna', followUpOn: '2026-12-20', capturedAt: new Date(2026, 11, 1).toISOString() });
    const mine = q2({ title: 'mine', dueDate: null, capturedAt: new Date(2026, 11, 2).toISOString() });
    expect(when(plan([today, waiting, mine]))).toEqual(['today 08:00-08:30', 'mine 08:30-09:00']);
  });

  it('does not fill best hours while any Today task does not fit', () => {
    const big = q1({ title: 'big', durationMinutes: 600 });
    const filler = q2({ title: 'filler', dueDate: null, capturedAt: new Date(2026, 11, 1).toISOString() });
    const r = plan([big, filler]);
    expect(r.overflow.map((t) => t.title)).toEqual(['big']);
    expect(when(r)).toEqual([]);
  });

  it("ignores meetings that make no sense, and other days' meetings", () => {
    const r = plan(
      [q1({ title: 'a' })],
      [meeting('09:00', '08:00'), meeting('08:00', '09:00', { planDate: '2026-12-19' })],
    );
    expect(r.slots.filter((s) => s.kind === 'meeting')).toEqual([]);
    expect(when(r)).toEqual(['a 08:00-08:30']);
  });

  it("falls back to the default hours when the owner's make no sense", () => {
    expect(usableHours({ workStart: '18:00', workEnd: '09:00', bestStart: '08:00', bestEnd: '11:00' })).toEqual(
      DEFAULT_HOURS,
    );
    expect(usableHours({ workStart: '08:00', workEnd: '17:00', bestStart: '06:00', bestEnd: '10:00' })).toMatchObject({
      bestStart: '08:00',
      bestEnd: '10:00',
    });
  });
});

describe('approving and adjusting the plan', () => {
  const stored = (over: Partial<DayPlan> = {}): DayPlan => ({
    id: 'p',
    planDate: TODAY,
    taskOrder: [],
    pins: {},
    approvedAt: at(7, 30).toISOString(),
    plannedIds: [],
    q1Ids: [],
    dayOff: false,
    wrappedAt: null,
    wrapMoves: [],
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  });

  it('approving the plan as shown changes nothing, even with Q2 waiting for the best hours', () => {
    const settings = { ...DEFAULT_HOURS, bestStart: '13:00', bestEnd: '15:00' };
    const tasks = [q3({ title: 'call' }), q2({ title: 'deep' }), q4({ title: 'tidy' })];
    const before = plan(tasks, [], at(7), settings);
    const after = plan(tasks, [], at(7), settings, stored({ taskOrder: plannedOrder(before) }));
    expect(when(after)).toEqual(when(before));
    expect(needsApproval(before, null)).toBe(true);
    expect(needsApproval(after, stored())).toBe(false);
  });

  it('keeps the approved order after a task completes', () => {
    const a = q4({ title: 'a' });
    const b = q1({ title: 'b' });
    const c = q3({ title: 'c' });
    const approved = stored({ taskOrder: [a.id, b.id, c.id] }); // the owner put the Q4 task first
    expect(when(plan([a, b, c], [], at(8), DEFAULT_HOURS, approved))).toEqual([
      'a 08:00-08:30',
      'b 08:30-09:00',
      'c 09:00-09:30',
    ]);
    const doneA = { ...a, completedAt: at(8, 10).toISOString() };
    expect(when(plan([doneA, b, c], [], at(8, 10), DEFAULT_HOURS, approved))).toEqual([
      'b 08:10-08:40',
      'c 08:40-09:10',
    ]);
  });

  it('keeps the approved order when a task in it joins a project (S-25)', () => {
    const [a, b] = [q3({ title: 'a' }), task({ title: 'b' })];
    const linked = { ...b, inActiveProject: true };
    const approved = stored({ taskOrder: [a.id, b.id] });
    expect(when(plan([a, linked], [], at(8), DEFAULT_HOURS, approved))).toEqual(['a 08:00-08:30', 'b 08:30-09:00']);
    expect(when(plan([a, linked], [], at(8)))).toEqual(['b 08:00-08:30', 'a 08:30-09:00']);
  });

  it('keeps a pinned task at its time and plans the rest around it', () => {
    const a = q1({ title: 'a', durationMinutes: 60 });
    const pinned = q4({ title: 'pinned' });
    const r = plan([a, pinned], [], at(7), DEFAULT_HOURS, stored({ approvedAt: null, pins: { [pinned.id]: '08:30' } }));
    expect(when(r)).toEqual(['pinned 08:30-09:00', 'a 09:00-10:00']); // a (1 h) no longer fits before the pin
    expect(taskSlots(r).find((s) => s.task.title === 'pinned')).toMatchObject({ pinned: true });
  });

  it('keeps a pinned task at its time while it is running', () => {
    const t = q1({ title: 't', durationMinutes: 60 });
    const other = q1({ title: 'other' });
    const r = plan([t, other], [], at(10, 5), DEFAULT_HOURS, stored({ pins: { [t.id]: '10:00' } }));
    expect(when(r)).toEqual(['t 10:00-11:00', 'other 11:00-11:30']);
    expect(taskSlots(r)[0]).toMatchObject({ pinned: true });
  });

  it('ignores a pin that has ended or is outside the work day', () => {
    const t = q1({ title: 't' });
    expect(when(plan([t], [], at(10), DEFAULT_HOURS, stored({ pins: { [t.id]: '09:00' } })))).toEqual([
      't 10:00-10:30',
    ]);
    expect(when(plan([t], [], at(7), DEFAULT_HOURS, stored({ pins: { [t.id]: '19:00' } })))).toEqual(['t 08:00-08:30']);
  });

  it('places a task added after approval by the rules and marks it new', () => {
    const a = q3({ title: 'a' });
    const approved = stored({ taskOrder: [a.id] });
    const late = q1({ title: 'late' });
    const r = plan([a, late], [], at(7), DEFAULT_HOURS, approved);
    expect(taskSlots(r).map((s) => [s.task.title, s.isNew])).toEqual([
      ['a', false],
      ['late', true],
    ]);
    expect(r.newTaskIds).toEqual([late.id]);
    expect(needsApproval(r, approved)).toBe(true);
  });

  it('a task added after approval that does not fit is new too', () => {
    const a = q1({ title: 'a', durationMinutes: 540 });
    const approved = stored({ taskOrder: [a.id] });
    const late = q1({ title: 'late' });
    const r = plan([a, late], [], at(8), DEFAULT_HOURS, approved);
    expect(r.overflow.map((t) => t.title)).toEqual(['late']);
    expect(r.newTaskIds).toEqual([late.id]);
    expect(needsApproval(r, approved)).toBe(true);
  });

  it('moving a task down swaps it with the next movable task and keeps the rest in order', () => {
    const tasks = [q1({ title: 'a' }), q1({ title: 'b' }), q1({ title: 'c' }), q1({ title: 'd' })];
    const fixed = q4({ title: 'fixed', startDate: TODAY, startTime: '08:30' });
    const r = plan([...tasks, fixed]);
    expect(when(r)).toEqual(['a 08:00-08:30', 'fixed 08:30-09:00', 'b 09:00-09:30', 'c 09:30-10:00', 'd 10:00-10:30']);
    const order = movedOrder(r, tasks[1].id, 'down') as string[];
    const byId = (ids: string[]) => ids.map((id) => [...tasks, fixed].find((t) => t.id === id)?.title);
    expect(byId(order)).toEqual(['a', 'fixed', 'c', 'b', 'd']);
    const moved = plan([...tasks, fixed], [], at(7), DEFAULT_HOURS, stored({ taskOrder: order }));
    expect(when(moved)).toEqual([
      'a 08:00-08:30',
      'fixed 08:30-09:00',
      'c 09:00-09:30',
      'b 09:30-10:00',
      'd 10:00-10:30',
    ]);
    expect(movedOrder(r, tasks[0].id, 'up')).toBeNull();
    expect(movedOrder(r, tasks[3].id, 'down')).toBeNull();
    expect(movedOrder(r, fixed.id, 'up')).toBeNull();
  });
});

describe('fixedTimeOn', () => {
  const at = (fields: Partial<Record<'startDate' | 'startTime' | 'dueDate' | 'dueTime', string | null>>) => ({
    startDate: null,
    startTime: null,
    dueDate: null,
    dueTime: null,
    ...fields,
  });
  it('is the start time on the start day, else the due time on a due day it does not start before', () => {
    expect(fixedTimeOn(at({ startDate: TODAY, startTime: '09:00', dueDate: TODAY, dueTime: '17:00' }), TODAY)).toBe('09:00');
    expect(fixedTimeOn(at({ dueDate: TODAY, dueTime: '15:00' }), TODAY)).toBe('15:00');
    expect(fixedTimeOn(at({ startDate: TODAY, dueDate: TODAY, dueTime: '15:00' }), TODAY)).toBe('15:00');
    expect(fixedTimeOn(at({ startDate: '2026-12-15', dueDate: TODAY, dueTime: '15:00' }), TODAY)).toBeNull();
    expect(fixedTimeOn(at({ dueDate: TODAY }), TODAY)).toBeNull();
    expect(fixedTimeOn(at({ dueDate: '2026-12-19', dueTime: '15:00' }), TODAY)).toBeNull();
  });
});
