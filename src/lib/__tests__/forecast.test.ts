import { buildDayPlan, type EstimateLookup } from '@/lib/day-plan';
import type { DayPlan } from '@/lib/day-plans';
import type { Estimate } from '@/lib/estimates';
import { buildForecastContext, type Forecast, forecastFor, forecastGroup, type ForecastInput, forecastLookup, type ForecastRange } from '@/lib/forecast';
import type { Meeting } from '@/lib/meetings';
import type { Task } from '@/lib/tasks';
import type { TimeEntry } from '@/lib/time-entries';

// Monday 21 Dec 2026, 08:00 device time; work day 08:00–17:00 (540 min; 432 in the bad case), Mon–Fri.
const MON = '2026-12-21';
const TUE = '2026-12-22';
const WED = '2026-12-23';
const THU = '2026-12-24';
const FRI = '2026-12-25';
const NEXT_MON = '2026-12-28';
const NEXT_TUE = '2026-12-29';
const LAST_THU = '2026-12-17';
const LAST_FRI = '2026-12-18';
const NOW = new Date(2026, 11, 21, 8, 0);
const SETTINGS = { workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00', workDays: [1, 2, 3, 4, 5] };
const Q1 = { important: true, urgent: true };
const Q2 = { important: true, urgent: false };
const Q4 = { important: false, urgent: false };
let seq = 0;

/** An open, undated task captured last week (so it is not on Today). */
function task(over: Partial<Task> = {}): Task {
  seq += 1;
  return {
    id: `t${String(seq).padStart(4, '0')}`,
    title: `task ${seq}`,
    rawInput: `task ${seq}`,
    dueDate: null,
    dueTime: null,
    important: null,
    urgent: null,
    startDate: null,
    startTime: null,
    durationMinutes: 60,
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
    repeatOf: null,
    waitingFor: null,
    followUpOn: null,
    followUpCount: 0,
    followedUpOn: null,
    meetingNoteId: null,
    sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
    capturedAt: new Date(Date.UTC(2026, 11, 14, 9) + seq * 1000).toISOString(),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

function meeting(planDate: string, startsAt: string, endsAt: string): Meeting {
  seq += 1;
  return { id: `m${seq}`, planDate, startsAt, endsAt, title: 'Meeting', source: 'owner', deletedAt: null, fieldEditedAt: {}, fieldSource: {} };
}

/** A zero-load recent day: meetings are known, and a usual day has none inside the work window. */
const KNOWN = [meeting(LAST_FRI, '18:00', '19:00')];

function dayOff(planDate: string): DayPlan {
  return { id: planDate, planDate, taskOrder: [], pins: {}, approvedAt: null, plannedIds: [], q1Ids: [], dayOff: true, wrappedAt: null, wrapMoves: [], fieldEditedAt: {}, fieldSource: {} };
}

function run(taskId: string, minutes: number, ended = true): TimeEntry {
  seq += 1;
  const start = Date.UTC(2026, 11, 18, 9);
  return {
    id: `e${seq}`,
    taskId,
    kind: 'timer',
    startedAt: new Date(start).toISOString(),
    endedAt: ended ? new Date(start + minutes * 60_000).toISOString() : null,
    minutes: null,
    fieldEditedAt: {},
    fieldSource: {},
  };
}

const similar = (count: number, over: Partial<Estimate> = {}): EstimateLookup => () => ({
  minutes: 60,
  low: 45,
  high: 60,
  count,
  basis: { kind: 'list', label: 'l' },
  ...over,
});

type Over = Partial<Omit<ForecastInput, 'tasks' | 'today'>>;

function forecast(target: Task, others: Task[] = [], over: Over = {}): Forecast | null {
  const tasks = [target, ...others];
  const base = { tasks, meetings: KNOWN, settings: SETTINGS, dayPlans: [], timeEntries: [], now: NOW, ...over };
  const today = buildDayPlan({ tasks, meetings: base.meetings, settings: SETTINGS, plan: null, now: base.now, estimates: base.estimates });
  return forecastFor(target, buildForecastContext({ ...base, today }));
}

function range(target: Task, others: Task[] = [], over: Over = {}): ForecastRange {
  const f = forecast(target, others, over);
  if (f?.kind !== 'range') throw new Error(`expected a range, got ${JSON.stringify(f)}`);
  return f;
}

const days = (f: ForecastRange) => [f.early, f.late];

describe('work ahead', () => {
  it("doesn't count older undated tasks in the same quadrant", () => {
    const backlog = Array.from({ length: 30 }, () => task({ ...Q2, durationMinutes: 120 }));
    expect(days(range(task(Q2), backlog))).toEqual([MON, MON]);
  });

  it('counts dated tasks in the same quadrant and higher quadrants, dated or not', () => {
    const day = { durationMinutes: 540 };
    expect(range(task(Q2), [task({ ...Q2, ...day, dueDate: '2027-01-15' })]).early).toBe(TUE);
    expect(range(task(Q2), [task({ ...Q1, ...day })]).early).toBe(TUE);
    expect(range(task(Q2), [task({ ...Q4, ...day, dueDate: '2027-01-15' })]).early).toBe(MON);
  });

  it('counts only what is due before it when the task has a due date too', () => {
    const target = task({ ...Q2, dueDate: '2027-01-10' });
    const day = { ...Q2, durationMinutes: 540 };
    expect(range(target, [task({ ...day, dueDate: '2027-01-11' })]).early).toBe(MON);
    expect(range(target, [task({ ...day, dueDate: '2027-01-09' })]).early).toBe(TUE);
    expect(range({ ...target, dueTime: '12:00' }, [task({ ...day, dueDate: '2027-01-10' })]).early).toBe(MON);
  });

  it('counts a task given a later day from that day on, whatever its quadrant', () => {
    const given = task({ ...Q4, startDate: TUE, durationMinutes: 540 });
    expect(range(task({ ...Q2, durationMinutes: 540 }), [given]).early).toBe(MON);
    expect(range(task({ ...Q2, durationMinutes: 600 }), [given]).early).toBe(WED);
  });

  it("counts today's plan, and only what is before the task when it is on Today", () => {
    const first = task({ ...Q1, dueDate: MON, durationMinutes: 300 });
    const last = task({ ...Q4, dueDate: MON, durationMinutes: 240 });
    expect(range(task(Q2), [first, last]).early).toBe(TUE);
    expect(range(first, [last]).late).toBe(TUE); // 300 × 1.5 = 450 > 432
    expect(range({ ...first, durationMinutes: 240 }, [last])).toMatchObject({ early: MON, late: MON });
    // An undated Q1 task that is not on Today can't push out what today's plan already holds.
    expect(range(last, [first, task({ ...Q1, durationMinutes: 540 })]).early).toBe(MON);
  });

  it('never counts waiting, completed, deleted or fixed-time tasks as effort ahead', () => {
    const big = { ...Q1, durationMinutes: 540 };
    const others = [
      task({ ...big, waitingFor: 'Anna', followUpOn: TUE }),
      task({ ...big, completedAt: '2026-12-18T10:00:00.000Z' }),
      task({ ...big, deletedAt: '2026-12-18T10:00:00.000Z' }),
      task({ ...big, startDate: '2027-01-20', startTime: '08:00' }),
    ];
    expect(days(range(task(Q2), others))).toEqual([MON, MON]);
  });

  it("doesn't count the task's own family, nor a subtask whose parent is counted", () => {
    const parent = task({ ...Q1, durationMinutes: 540 });
    const child = task({ ...Q1, parentId: parent.id, durationMinutes: 540 });
    expect(range(child, [parent]).early).toBe(MON);
    expect(range(parent, [child]).early).toBe(MON);
    expect(range(task(Q2), [parent, child]).early).toBe(TUE); // 540, not 1080
  });
});

describe('free time', () => {
  const busyMornings = [TUE, WED, MON].map((d) => meeting(d, '08:00', '14:00'));

  it('spreads a long task over days', () => {
    // 3 free hours a day: a 6-hour task never fits one gap, and is ready on the second day.
    expect(range(task({ ...Q2, durationMinutes: 360 }), [], { meetings: [...KNOWN, ...busyMornings] }).early).toBe(TUE);
  });

  it('takes the usual meeting load off work days with no meetings stored', () => {
    const usual = [meeting(LAST_THU, '09:00', '11:00'), meeting(LAST_THU, '10:00', '12:00'), meeting(LAST_FRI, '08:00', '13:00')];
    // (180 + 300) / 2 = 240 off: today 540, Tuesday 300.
    expect(range(task({ ...Q2, durationMinutes: 840 }), [], { meetings: usual }).early).toBe(TUE);
    expect(range(task({ ...Q2, durationMinutes: 845 }), [], { meetings: usual }).early).toBe(WED);
    // A short meeting stored on Tuesday: only that one counts.
    const stored = [...usual, meeting(TUE, '09:00', '09:30')];
    expect(range(task({ ...Q2, durationMinutes: 1050 }), [], { meetings: stored }).early).toBe(TUE);
  });

  it('has none on weekends and planned days off, today included', () => {
    const long = task({ ...Q2, durationMinutes: 600 });
    expect(range(long, [], { dayPlans: [dayOff(TUE)] }).early).toBe(WED);
    expect(range(task(Q2), [], { dayPlans: [dayOff(MON)] }).early).toBe(TUE);
    const friday = { now: new Date(2026, 11, 25, 16, 30) };
    expect(range(task(Q2), [], friday).early).toBe(NEXT_MON);
    expect(range(task(Q2), [], { now: new Date(2026, 11, 26, 10, 0) }).early).toBe(NEXT_MON);
  });

  it("doesn't count today's slots that have passed", () => {
    const morning = task({ ...Q2, startDate: MON, startTime: '09:00', durationMinutes: 180 });
    const logged = [run(morning.id, 180)];
    const at = (h: number, m = 0) => ({ now: new Date(2026, 11, 21, h, m), timeEntries: logged });
    // Work day over: nothing is ready today, though the morning's task is still open.
    expect(range(task(Q2), [morning], at(17, 30)).early).toBe(TUE);
    // At 11:00 one hour of its slot is left, plus 12:00–17:00: 360 minutes, 15 of them still its own.
    expect(range(task({ ...Q2, durationMinutes: 345 }), [morning], at(11)).early).toBe(MON);
    expect(range(task({ ...Q2, durationMinutes: 350 }), [morning], at(11)).early).toBe(TUE);
  });

  describe('a task set for today outside the free work time', () => {
    const evening = (over: Partial<Task> = {}) => task({ ...Q2, startDate: MON, startTime: '19:00', durationMinutes: 120, ...over });
    const at = (h: number, m = 0) => new Date(2026, 11, 21, h, m);

    it('frees no time for others, with or without logged time', () => {
      const own = evening();
      for (const minutes of [0, 60, 120]) {
        const timeEntries = minutes ? [run(own.id, minutes)] : [];
        expect(days(range(task({ ...Q2, durationMinutes: 30 }), [own], { now: at(17, 30), timeEntries }))[0]).toBe(TUE);
      }
    });

    it('takes no work time from others either', () => {
      expect(range(task({ ...Q2, durationMinutes: 540 }), [evening()]).early).toBe(MON);
      expect(range(task({ ...Q2, durationMinutes: 545 }), [evening()]).early).toBe(TUE);
    });

    it('counts a slot over a meeting, or over another task, once', () => {
      const ten = () => evening({ startTime: '10:00', durationMinutes: 60 });
      const one = ten();
      const meetings = [...KNOWN, meeting(MON, '10:00', '11:00')];
      const timeEntries = [run(one.id, 45)];
      expect(range(task({ ...Q2, durationMinutes: 480 }), [one], { meetings, timeEntries }).early).toBe(MON);
      expect(range(task({ ...Q2, durationMinutes: 485 }), [one], { meetings, timeEntries }).early).toBe(TUE);
      expect(range(task({ ...Q2, durationMinutes: 480 }), [ten(), ten()]).early).toBe(MON);
      expect(range(task({ ...Q2, durationMinutes: 485 }), [ten(), ten()]).early).toBe(TUE);
    });

    it('as a subtask, still makes its parent ready today', () => {
      const parent = task({ ...Q2, durationMinutes: null });
      expect(range(parent, [evening({ parentId: parent.id })], { now: at(17, 30) }).early).toBe(MON);
      const sized = task({ ...Q2, durationMinutes: 120 });
      expect(range(sized, [evening({ parentId: sized.id })], { now: at(17, 30) }).early).toBe(MON);
    });
  });

  it('keeps 20% of each day for new work in the bad case', () => {
    const lookup = similar(9, { minutes: 435, high: 435 });
    expect(days(range(task({ ...Q2, durationMinutes: null }), [], { estimates: lookup }))).toEqual([MON, TUE]);
    const fits = similar(9, { minutes: 430, high: 430 });
    expect(days(range(task({ ...Q2, durationMinutes: null }), [], { estimates: fits }))).toEqual([MON, MON]);
  });
});

describe('effort', () => {
  it('uses the history spread, else 1.5 times the length, in the bad case', () => {
    expect(range(task({ ...Q2, durationMinutes: 290 })).late).toBe(TUE); // 435 > 432
    expect(range(task({ ...Q2, durationMinutes: 285 })).late).toBe(MON); // 427.5 → 430
    // Your own length scales by the history's ratio: 290 × 60/60.
    expect(range(task({ ...Q2, durationMinutes: 290 }), [], { estimates: similar(9) }).late).toBe(MON);
  });

  it('takes logged time off, down to 15 minutes, and ignores a running timer', () => {
    const target = task({ ...Q2, durationMinutes: 600 });
    expect(range(target).early).toBe(TUE);
    expect(range(target, [], { timeEntries: [run(target.id, 60)] }).early).toBe(MON);
    expect(range(target, [], { timeEntries: [run(target.id, 60, false)] }).early).toBe(TUE);
    const done = task({ ...Q2, durationMinutes: 60 });
    const late = { now: new Date(2026, 11, 21, 16, 45), timeEntries: [run(done.id, 200)] };
    expect(range(done, [], late).early).toBe(MON); // exactly 15 minutes left today
    expect(range(done, [], { ...late, now: new Date(2026, 11, 21, 16, 46) }).early).toBe(TUE);
  });

  it("adds up a parent's open subtasks, unless the parent has its own length", () => {
    const parent = task({ ...Q2, durationMinutes: null });
    const subs = [1, 2].map(() => task({ parentId: parent.id, durationMinutes: 300 }));
    expect(range(parent, subs).early).toBe(TUE);
    expect(range({ ...parent, durationMinutes: 300 }, subs).early).toBe(MON);
    expect(range(parent, [subs[0], { ...subs[1], completedAt: '2026-12-18T10:00:00.000Z' }]).early).toBe(MON);
  });
});

describe('subtasks set at a time', () => {
  const at = (parentId: string, durationMinutes: number) => task({ parentId, startDate: TUE, startTime: '08:00', durationMinutes });

  it('make the parent ready on their day, without counting their time twice', () => {
    const parent = task({ ...Q2, durationMinutes: null });
    expect(days(range(parent, [at(parent.id, 300)]))).toEqual([TUE, TUE]);
    // Another subtask still needs its own time: the 240 left free on Tuesday, when the parent can start.
    const rest = (durationMinutes: number) => task({ parentId: parent.id, durationMinutes });
    expect(range(parent, [at(parent.id, 300), rest(240)]).early).toBe(TUE);
    expect(range(parent, [at(parent.id, 300), rest(245)]).early).toBe(WED);
  });

  it("take their part of the parent's own length", () => {
    const parent = task({ ...Q2, durationMinutes: 540 });
    expect(range(parent, [at(parent.id, 300)]).early).toBe(TUE); // 240 left, 240 free
    expect(range({ ...parent, durationMinutes: 545 }, [at(parent.id, 300)]).early).toBe(WED);
  });
});

describe('when it can start', () => {
  it('starts no earlier than its own start date or the latest one of its subtasks', () => {
    expect(range(task({ ...Q2, startDate: THU })).early).toBe(THU);
    const parent = task(Q2);
    expect(range(parent, [task({ parentId: parent.id, startDate: WED })]).early).toBe(WED);
  });

  it('is ready on its own day when fixed at a time', () => {
    const target = task({ ...Q2, startDate: WED, startTime: '10:00' });
    expect(days(range(target, [task({ ...Q1, durationMinutes: 5000 })]))).toEqual([WED, WED]);
  });
});

describe('no range', () => {
  it('is null for completed and deleted tasks, and names who a waiting task waits for', () => {
    expect(forecast(task({ completedAt: '2026-12-21T07:00:00.000Z' }))).toBeNull();
    expect(forecast(task({ deletedAt: '2026-12-21T07:00:00.000Z' }))).toBeNull();
    expect(forecast(task({ waitingFor: 'Anna', followUpOn: TUE }))).toEqual({ kind: 'waiting', name: 'Anna' });
  });

  it('is too far beyond 56 days, with the good case when that one fits', () => {
    // 40 work days in the horizon: 21,600 minutes, 17,280 in the bad case.
    expect(forecast(task({ ...Q2, durationMinutes: 21_605 }))).toEqual({ kind: 'too-far', early: null });
    expect(forecast(task({ ...Q2, durationMinutes: 17_285 }), [], { estimates: similar(9) })).toEqual({ kind: 'too-far', early: '2027-02-03' }); // the 33rd work day
    expect(forecast(task({ ...Q2, durationMinutes: 17_280 }), [], { estimates: similar(9) })?.kind).toBe('range');
  });
});

describe('confidence', () => {
  const unsized = (over: Partial<Task> = {}) => task({ ...Q2, durationMinutes: null, ...over });

  it('is low with no length and no history', () => {
    expect(range(unsized())).toMatchObject({ confidence: 'low', reason: 'no similar tasks timed yet' });
  });

  it('is high from 8 similar tasks, or with your own length', () => {
    expect(range(unsized(), [], { estimates: similar(7) })).toMatchObject({ confidence: 'medium', reason: 'only 7 similar tasks timed' });
    expect(range(unsized(), [], { estimates: similar(8) })).toMatchObject({ confidence: 'high', reason: 'from 8 similar tasks' });
    expect(range(task(Q2))).toMatchObject({ confidence: 'high', reason: 'your own length' });
  });

  it('drops after 5 work days away and is low after 10, not counting weekends and days off', () => {
    const on = (startDate: string) => task({ ...Q2, startDate });
    expect(range(on(NEXT_MON)).confidence).toBe('high'); // 5th work day
    expect(range(on(NEXT_TUE))).toMatchObject({ confidence: 'medium', reason: 'more than 5 work days away' });
    expect(range(on(NEXT_TUE), [], { dayPlans: [dayOff(FRI)] }).confidence).toBe('high');
    expect(range(on('2027-01-04')).confidence).toBe('medium'); // 10th
    expect(range(on('2027-01-05'))).toMatchObject({ confidence: 'low', reason: 'more than 10 work days away' });
  });

  it('is not high when the range is wider than 2 work days', () => {
    const history = similar(9);
    const sized = (durationMinutes: number) => range(task({ ...Q2, durationMinutes }), [], { estimates: history });
    // Bad case 432 a day: 1,080 min → Tue / Wed; with a wide history the late end moves out.
    expect(sized(1080)).toMatchObject({ early: TUE, late: WED, confidence: 'high' });
    const wide = (high: number) => range(task({ ...Q2, durationMinutes: 540 }), [], { estimates: similar(9, { minutes: 60, high }) });
    expect(wide(120)).toMatchObject({ early: MON, late: WED, confidence: 'high' }); // 2 apart
    expect(wide(180)).toMatchObject({ early: MON, late: THU, confidence: 'medium', reason: 'a wide range' }); // 3 apart
  });

  it('drops one level with no recent meetings, once the range goes past today', () => {
    const reason = 'no recent meetings to judge your free time';
    expect(range(task({ ...Q2, startDate: TUE }), [], { meetings: [] })).toMatchObject({ early: TUE, confidence: 'medium', reason });
    expect(range(unsized({ startDate: TUE }), [], { meetings: [], estimates: similar(5) })).toMatchObject({ confidence: 'low', reason });
    expect(range(task(Q2), [], { meetings: [] }).confidence).toBe('high');
  });

  it('is low while a subtask waits on someone', () => {
    const parent = task(Q2);
    const sub = task({ parentId: parent.id, waitingFor: 'Anna', followUpOn: TUE });
    expect(range(parent, [sub])).toMatchObject({ confidence: 'low', reason: 'a subtask waits for Anna' });
  });
});

it('prepares a lookup only when asked, once', () => {
  const target = task(Q2);
  const today = buildDayPlan({ tasks: [target], meetings: KNOWN, settings: SETTINGS, plan: null, now: NOW });
  const input = jest.fn(() => ({ tasks: [target], meetings: KNOWN, settings: SETTINGS, dayPlans: [], timeEntries: [], today, now: NOW }));
  const lookup = forecastLookup(input);
  expect(input).not.toHaveBeenCalled();
  expect(lookup(target)).toMatchObject({ kind: 'range', early: MON });
  expect(lookup(target)).toBe(lookup(target));
  expect(input).toHaveBeenCalledTimes(1);
});

it('never puts the bad case before the good case', () => {
  // A small fixed-seed generator, so a failure can be repeated.
  let state = 7;
  const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
  const dates = [null, null, MON, TUE, THU, NEXT_MON, '2027-01-12'];
  for (let round = 0; round < 60; round++) {
    const tasks = Array.from({ length: 12 }, () =>
      task({
        important: next(2) === 0,
        urgent: [true, false, null][next(3)],
        dueDate: dates[next(dates.length)],
        startDate: next(3) === 0 ? dates[next(dates.length)] : null,
        startTime: null,
        durationMinutes: [null, 15, 60, 240, 700][next(5)],
      }),
    );
    const estimates: EstimateLookup = () => (round % 2 ? { minutes: 45, low: 20, high: 45 + next(90), count: next(12) + 3, basis: { kind: 'list', label: 'l' } } : null);
    for (const [i, target] of tasks.entries()) {
      const f = forecast(target, tasks.filter((_, j) => j !== i), { estimates });
      if (f?.kind === 'range') expect(f.late >= f.early).toBe(true);
    }
  }
});

describe('forecastGroup (S-25)', () => {
  /** Deadlines by task id, as an active project gives them. */
  function group(members: Task[], others: Task[] = [], over: Over = {}, deadlines: Record<string, string> = {}) {
    const tasks = [...members, ...others];
    const base = { tasks, meetings: KNOWN, settings: SETTINGS, dayPlans: [], timeEntries: [], now: NOW, ...over };
    const today = buildDayPlan({ tasks, meetings: base.meetings, settings: SETTINGS, plan: null, now: base.now });
    const ctx = buildForecastContext({ ...base, today });
    return forecastGroup(members.filter((t) => t.parentId === null), ctx, (t) => {
      const deadline = deadlines[t.id] ?? null;
      return deadline !== null && (t.dueDate === null || deadline < t.dueDate) ? deadline : t.dueDate;
    });
  }
  // 08:00–14:00 in meetings: 3 free hours a day.
  const busy = [...KNOWN, ...[MON, TUE, WED, THU, FRI, NEXT_MON].map((d) => meeting(d, '08:00', '14:00'))];

  it('adds up undated tasks that would each fit alone', () => {
    const ten = Array.from({ length: 10 }, () => task(Q2));
    expect(range(ten[9], ten.slice(0, 9), { meetings: busy }).early).toBe(MON);
    expect(group(ten, [], { meetings: busy }).early).toBe(THU); // 10 h at 3 h a day: day 4
  });

  it('matches the forecast of a single task', () => {
    const others = [task({ ...Q1, durationMinutes: 540 }), task({ ...Q2, dueDate: WED, durationMinutes: 200 })];
    for (const over of [{}, { dueDate: MON }, { startDate: WED }, { durationMinutes: 900 }, { startDate: WED, startTime: '10:00' }]) {
      const one = task({ ...Q2, ...over });
      const { early, late } = range(one, others);
      expect(group([one], others)).toEqual({ early, late });
    }
  });

  it('counts work ahead of any member once, and never its members or their subtasks', () => {
    const before = task({ ...Q1, durationMinutes: 540 });
    expect(group([task(Q2), task(Q4)], [before]).early).toBe(TUE);
    const parent = task({ ...Q2, durationMinutes: 300 });
    const sub = task({ ...Q1, parentId: parent.id, durationMinutes: 300 });
    expect(group([parent, task({ ...Q2, durationMinutes: 240 })], [sub]).early).toBe(MON);
  });

  it('puts undated work of a project due sooner first, not the reverse', () => {
    const soon = task({ ...Q2, durationMinutes: 540 });
    const far = task({ ...Q2, durationMinutes: 540 });
    const deadlines = { [soon.id]: '2027-01-15', [far.id]: '2027-01-29' };
    expect(group([soon], [far], {}, deadlines).early).toBe(MON);
    expect(group([far], [soon], {}, deadlines).early).toBe(TUE);
  });

  it('starts each member on its own day, and waits for one set at a time without adding its effort', () => {
    expect(group([task(Q2), task({ ...Q2, startDate: WED })]).early).toBe(WED);
    const fixed = task({ ...Q2, startDate: TUE, startTime: '08:00', durationMinutes: 540 });
    expect(group([task(Q2), fixed])).toEqual({ early: TUE, late: TUE });
    expect(group([task({ ...Q2, startDate: '2027-06-01', startTime: '08:00' })])).toEqual({ early: null, late: null });
  });

  it('is null past the horizon', () => {
    expect(group([task({ ...Q2, durationMinutes: 21_605 })])).toEqual({ early: null, late: null });
  });
});
