import { type TaskSlot } from '@/lib/day-plan';
import type { Meeting } from '@/lib/meetings';
import { dayCapacity, deferFields, deferrable, formatMinutes, type OverloadInput, overloadOf } from '@/lib/overload';
import { type Task, todayTasks } from '@/lib/tasks';

// Monday 21 Dec 2026, 08:00 device time; work day 08:00-17:00 (9 h), Mon-Fri.
const MON = '2026-12-21';
const TUE = '2026-12-22';
const WED = '2026-12-23';
const THU = '2026-12-24';
const SAT = '2026-12-26';
const monday = new Date(2026, 11, 21, 8, 0);
const HOURS = { workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00' };
const Q = {
  1: { important: true, urgent: true },
  2: { important: true, urgent: false },
  3: { important: false, urgent: true },
  4: { important: false, urgent: false },
} as const;
let seq = 0;

function task(over: Partial<Task> = {}): Task {
  seq += 1;
  return {
    id: `t${String(seq).padStart(3, '0')}`,
    title: `task ${seq}`,
    rawInput: `task ${seq}`,
    dueDate: MON,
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
    capturedAt: new Date(2026, 11, 20, 9, seq).toISOString(),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

function meeting(planDate: string, startsAt: string, endsAt: string): Meeting {
  seq += 1;
  return { id: `m${seq}`, planDate, startsAt, endsAt, title: 'Meeting', source: 'owner', deletedAt: null, fieldEditedAt: {}, fieldSource: {} };
}

function input(tasks: Task[], over: Partial<OverloadInput<Task>> = {}): OverloadInput<Task> {
  return { tasks, meetings: [], settings: { ...HOURS, workDays: [1, 2, 3, 4, 5] }, plan: null, now: monday, ...over };
}

const titles = (list: { task: Task }[]) => list.map((d) => d.task.title);

describe('formatMinutes', () => {
  it('reads as hours and minutes', () => {
    expect(formatMinutes(90)).toBe('1 h 30m');
    expect(formatMinutes(45)).toBe('45m');
    expect(formatMinutes(120)).toBe('2 h');
    expect(formatMinutes(0)).toBe('0 h');
  });
});

describe('today', () => {
  it('is overloaded when a task fits in no gap, even with enough minutes in total', () => {
    // 08:00-13:30 with five 30-minute meetings: six 30-minute gaps (3 h free) and a 1 h task.
    const meetings = ['08', '09', '10', '11', '12'].map((h) => meeting(MON, `${h}:30`, `${Number(h) + 1}:00`.padStart(5, '0')));
    const t = task({ title: 'report', durationMinutes: 60, ...Q[3] });
    const { day } = overloadOf(input([t], { meetings, settings: { ...HOURS, workEnd: '13:30', workDays: [1, 2, 3, 4, 5] } }));
    expect(day).toMatchObject({ overMinutes: 60 });
    expect(day?.suggestions).toEqual([{ task: t, to: TUE, deleteHint: false }]);
  });

  it('is not overloaded when everything fits', () => {
    expect(overloadOf(input([task({ durationMinutes: 60 })]))).toEqual({ day: null, week: null });
  });

  it('suggests Q4, then Q3, then Q2; never Q1, a task at a set time or one due at a time', () => {
    const tasks = [
      task({ title: 'q1', durationMinutes: 60, ...Q[1] }),
      task({ title: 'q2', durationMinutes: 30, ...Q[2] }),
      task({ title: 'q3', durationMinutes: 30, ...Q[3] }),
      task({ title: 'q4', durationMinutes: 30, ...Q[4] }),
      task({ title: 'fixed', durationMinutes: 30, startDate: MON, startTime: '08:00', ...Q[4] }),
      task({ title: 'timed', durationMinutes: 30, dueTime: '09:30', ...Q[4] }),
    ];
    // 2 h of work day for 3 h 30m of tasks.
    const { day } = overloadOf(input(tasks, { settings: { ...HOURS, workEnd: '10:00', workDays: [1, 2, 3, 4, 5] } }));
    expect(day?.overMinutes).toBe(90);
    expect(titles(day!.suggestions)).toEqual(['q4', 'q3', 'q2']);
    expect(day!.suggestions.map((s) => s.deleteHint)).toEqual([true, false, false]);
  });

  it('suggests a task of an active project after Q4 and Q3 ones, without a delete hint (S-25)', () => {
    const far = { durationMinutes: 30, dueDate: null, startDate: MON };
    const tasks = [
      task({ title: 'project', inActiveProject: true, ...far }),
      task({ title: 'q3', ...far, ...Q[3] }),
      task({ title: 'plain', ...far }),
      task({ title: 'q1', durationMinutes: 60, ...Q[1] }),
    ];
    // 1 h of work day for 2 h 30m of tasks.
    const { day } = overloadOf(input(tasks, { settings: { ...HOURS, workEnd: '09:00', workDays: [1, 2, 3, 4, 5] } }));
    expect(day!.suggestions.map((s) => [s.task.title, s.deleteHint])).toEqual([['plain', true], ['q3', false], ['project', false]]);
  });

  it('suggests only as many as needed', () => {
    const tasks = [
      task({ title: 'q1', durationMinutes: 60, ...Q[1] }),
      task({ title: 'q2', durationMinutes: 30, ...Q[2] }),
      task({ title: 'q3', durationMinutes: 30, ...Q[3] }),
      task({ title: 'q4', durationMinutes: 30, ...Q[4] }),
      task({ title: 'q4b', durationMinutes: 15, ...Q[4] }),
    ];
    // 2 h 30m free for 2 h 45m: leaving out the 15-minute Q4 is enough.
    const { day } = overloadOf(input(tasks, { settings: { ...HOURS, workEnd: '10:30', workDays: [1, 2, 3, 4, 5] } }));
    expect(titles(day!.suggestions)).toEqual(['q4b']);
  });

  it('drops a suggestion that turns out not to be needed', () => {
    // 1 h 40m free for 2 h 10m: the 10-minute Q4 alone is not enough; once the Q3 goes, it can stay.
    const tasks = [
      task({ title: 'q1', durationMinutes: 60, ...Q[1] }),
      task({ title: 'q3', durationMinutes: 60, ...Q[3] }),
      task({ title: 'q4', durationMinutes: 10, ...Q[4] }),
    ];
    const { day } = overloadOf(input(tasks, { settings: { ...HOURS, workEnd: '09:40', workDays: [1, 2, 3, 4, 5] } }));
    expect(titles(day!.suggestions)).toEqual(['q3']);
  });

  it('suggests only deferrals that help when nothing can make the day fit', () => {
    // A 2 h Q1 task can never fit in 1 h 30m; the Q4 next to it is placed and deferring it helps nothing.
    const tasks = [task({ title: 'big', durationMinutes: 120, ...Q[1] }), task({ title: 'q4', durationMinutes: 30, ...Q[4] })];
    const { day } = overloadOf(input(tasks, { settings: { ...HOURS, workEnd: '09:30', workDays: [1, 2, 3, 4, 5] } }));
    expect(day).toMatchObject({ overMinutes: 120, suggestions: [] });
  });

  it('suggests an undated task before a dated one of the same priority', () => {
    const dated = task({ title: 'dated', durationMinutes: 30, ...Q[4] });
    const undated = task({ title: 'undated', dueDate: null, durationMinutes: 30, capturedAt: new Date(2026, 11, 21, 7, 0).toISOString(), ...Q[4] });
    const big = task({ title: 'big', durationMinutes: 60, ...Q[1] });
    const { day } = overloadOf(input([big, dated, undated], { settings: { ...HOURS, workEnd: '09:30', workDays: [1, 2, 3, 4, 5] } }));
    expect(titles(day!.suggestions)).toEqual(['undated']);
  });

  it('never tells the owner to defer a pinned task or a best-hours filler', () => {
    const t = task({ ...Q[4] });
    const slot = { kind: 'task', task: t, start: '08:00', end: '08:30', fixed: false, pinned: false, estimated: true, fill: false, isNew: false, conflict: false } as TaskSlot;
    expect(deferrable(t, monday, slot)).toBe(true);
    expect(deferrable(t, monday, { ...slot, pinned: true })).toBe(false);
    expect(deferrable(t, monday, { ...slot, fill: true })).toBe(false);
    expect(deferrable(task({ ...Q[1] }), monday)).toBe(false);
  });

  it('is not flagged once the work day is over (the list reads "Left for tomorrow")', () => {
    const late = new Date(2026, 11, 21, 18, 0);
    expect(overloadOf(input([task({ ...Q[4] })], { now: late })).day).toBeNull();
  });
});

describe('next 7 days', () => {
  it('counts no hours for waiting tasks (S-11)', () => {
    const tasks = [
      task({ title: 'a', dueDate: WED, durationMinutes: 600, ...Q[2], waitingFor: 'Anna', followUpOn: TUE }),
      task({ title: 'b', dueDate: WED, durationMinutes: 600, ...Q[2], waitingFor: 'Anna', followUpOn: TUE }),
      task({ title: 'c', dueDate: WED, durationMinutes: 600, ...Q[4], waitingFor: 'Ben', followUpOn: TUE }),
      task({ title: 'fixed', startDate: TUE, startTime: '08:00', durationMinutes: 540, waitingFor: 'Ben', followUpOn: TUE }),
    ];
    expect(overloadOf(input(tasks)).week).toBeNull();
    expect(dayCapacity(TUE, input(tasks))).toBe(540);
  });

  it('lets work due later in the week use earlier free days', () => {
    const tasks = [task({ dueDate: TUE, durationMinutes: 450 }), task({ dueDate: TUE, durationMinutes: 450 })];
    // 15 h due by Tuesday; Monday and Tuesday have 18 h.
    expect(overloadOf(input(tasks)).week).toBeNull();
  });

  it('names the first day whose work due by then exceeds the free time, and defers the least to fit', () => {
    const tasks = [
      task({ title: 'a', dueDate: WED, durationMinutes: 600, ...Q[2] }),
      task({ title: 'b', dueDate: WED, durationMinutes: 600, ...Q[2] }),
      task({ title: 'c', dueDate: WED, durationMinutes: 600, ...Q[4] }),
    ];
    const { day, week } = overloadOf(input(tasks));
    expect(day).toBeNull();
    expect(week).toMatchObject({ day: WED, dueMinutes: 1800, freeMinutes: 1620 });
    expect(week?.suggestions).toEqual([{ task: tasks[2], to: THU, deleteHint: true }]);
  });

  it('gives days that are not work days no time, unless the owner works them', () => {
    const friday = new Date(2026, 11, 25, 8, 0);
    const tasks = [task({ dueDate: SAT, durationMinutes: 600, ...Q[4] })];
    const monFri = input(tasks, { now: friday });
    expect(dayCapacity(SAT, monFri)).toBe(0);
    expect(overloadOf(monFri).week).toMatchObject({ day: SAT, dueMinutes: 600, freeMinutes: 540 });
    const withSat = input(tasks, { now: friday, settings: { ...HOURS, workDays: [1, 2, 3, 4, 5, 6] } });
    expect(dayCapacity(SAT, withSat)).toBe(540);
    expect(overloadOf(withSat).week).toBeNull();
  });

  it("takes a future day's meetings and tasks at a set time out of its free time", () => {
    const tasks = [task({ startDate: TUE, startTime: '09:00', durationMinutes: 60, dueDate: null })];
    expect(dayCapacity(TUE, input(tasks, { meetings: [meeting(TUE, '13:00', '15:00')] }))).toBe(540 - 60 - 120);
  });

  it("carries today's tasks that don't fit into the next work day", () => {
    // 1 h a day; today holds a 2 h Q1 task (it can't be deferred), Tuesday a 1 h one.
    const tasks = [task({ durationMinutes: 120, ...Q[1] }), task({ dueDate: TUE, durationMinutes: 60, ...Q[1] })];
    const { day, week } = overloadOf(input(tasks, { settings: { ...HOURS, workEnd: '09:00', workDays: [1, 2, 3, 4, 5] } }));
    expect(day).toMatchObject({ overMinutes: 120, suggestions: [] });
    expect(week).toMatchObject({ day: TUE, dueMinutes: 180, freeMinutes: 120, suggestions: [] });
  });

  it("counts the time of optional best-hours fillers as free", () => {
    // 2 h a day; today a 30m task and a 90m undated Q2 filler; 3 h 20m due Tuesday fits in 4 h.
    const settings = { ...HOURS, workEnd: '10:00', workDays: [1, 2, 3, 4, 5] };
    const tasks = [
      task({ durationMinutes: 30, ...Q[1] }),
      task({ dueDate: null, durationMinutes: 90, ...Q[2] }),
      task({ dueDate: TUE, durationMinutes: 200, ...Q[1] }),
    ];
    expect(overloadOf(input(tasks, { settings })).week).toBeNull();
  });

  it('when the week cannot fit even so, still suggests what reduces the shortfall', () => {
    // Q1 work due Tuesday is over on its own; deferring today's Q4 frees an hour, so it is suggested.
    const settings = { ...HOURS, workEnd: '10:00', workDays: [1, 2, 3, 4, 5] };
    const q4 = task({ title: 'q4', durationMinutes: 60, ...Q[4] });
    const tasks = [task({ dueDate: TUE, durationMinutes: 480, ...Q[1] }), q4];
    const { day, week } = overloadOf(input(tasks, { settings }));
    expect(day).toBeNull();
    expect(week).toMatchObject({ day: TUE });
    expect(week?.suggestions.map((d) => d.task)).toEqual([q4]);
  });

  it('never counts undated tasks', () => {
    const tasks = [task({ dueDate: null, durationMinutes: 10_000, ...Q[4] })];
    expect(overloadOf(input(tasks))).toEqual({ day: null, week: null });
  });

  it('defers to the first work day after the 7 days when none of them has room', () => {
    const full = [MON, TUE, WED, THU, '2026-12-25'].map((d) => task({ dueDate: d, durationMinutes: 540, ...Q[1] }));
    const extra = task({ title: 'extra', durationMinutes: 60, ...Q[4] });
    const { day, week } = overloadOf(input([...full, extra]));
    expect(week).toBeNull();
    expect(day?.suggestions).toEqual([{ task: extra, to: '2026-12-28', deleteHint: true }]);
  });
});

describe('deferFields', () => {
  it('moves the due date of a task due by the target day, with a start date that would keep it on Today', () => {
    expect(deferFields(task({ dueDate: MON }), TUE, MON)).toEqual({ due_date: TUE });
    expect(deferFields(task({ dueDate: MON, startDate: '2026-12-18' }), TUE, MON)).toEqual({ due_date: TUE, start_date: TUE });
  });

  it('never brings a later deadline forward or invents one: only the start moves', () => {
    expect(deferFields(task({ startDate: MON, dueDate: '2026-12-25' }), TUE, MON)).toEqual({ start_date: TUE });
    expect(deferFields(task({ dueDate: null }), TUE, MON)).toEqual({ start_date: TUE });
  });

  it('drops an old start time when it moves the start', () => {
    expect(deferFields(task({ dueDate: MON, startDate: '2026-12-18', startTime: '09:00' }), TUE, MON)).toEqual({
      due_date: TUE,
      start_date: TUE,
      start_time: null,
    });
  });

  it('takes an undated task captured today off Today', () => {
    const t = task({ dueDate: null, capturedAt: new Date(2026, 11, 21, 7, 0).toISOString() });
    const moved = { ...t, startDate: deferFields(t, TUE, MON).start_date ?? null };
    expect(overloadOf(input([moved])).day).toBeNull();
    expect(todayTasks([moved], monday)).toEqual([]);
  });
});
