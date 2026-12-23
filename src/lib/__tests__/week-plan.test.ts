import { buildDayPlan } from '@/lib/day-plan';
import type { Meeting } from '@/lib/meetings';
import { DEFAULT_HOURS, DEFAULT_WORK_DAYS } from '@/lib/settings';
import type { Task } from '@/lib/tasks';
import {
  buildWeekPlan,
  needsWeekApproval,
  type WeekApproval,
  type WeekDraft,
  type WeekPlanResult,
  type WeekTaskSlot,
  weekPlanDays,
} from '@/lib/week-plan';

// Wednesday 23 Dec 2026, device time. The window is Thu 24 – Wed 30; work days Mon–Fri, so
// Thu 24, Fri 25, Mon 28, Tue 29, Wed 30.
const TODAY = '2026-12-23';
const THU = '2026-12-24';
const FRI = '2026-12-25';
const SAT = '2026-12-26';
const MON = '2026-12-28';
const TUE = '2026-12-29';
const WED = '2026-12-30';
const AFTER = '2026-12-31';
const NOW = new Date(2026, 11, 23, 7, 0);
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
    // Captured before today, so an undated task is not on Today.
    capturedAt: new Date(2026, 11, 20, 9, seq).toISOString(),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

function meeting(planDate: string, startsAt: string, endsAt: string): Meeting {
  seq += 1;
  return {
    id: `m${seq}`,
    planDate,
    startsAt,
    endsAt,
    title: `meeting ${seq}`,
    source: 'owner',
    deletedAt: null,
    fieldEditedAt: {},
    fieldSource: {},
  };
}

const q1 = (over: Partial<Task> = {}) => task({ important: true, urgent: true, ...over });
const q2 = (over: Partial<Task> = {}) => task({ important: true, urgent: false, ...over });
const q3 = (over: Partial<Task> = {}) => task({ important: false, urgent: true, ...over });
const q4 = (over: Partial<Task> = {}) => task({ important: false, urgent: false, ...over });

type Hours = { workStart: string; workEnd: string; bestStart: string; bestEnd: string; workDays: number[] };
const SETTINGS: Hours = { ...DEFAULT_HOURS, workDays: [...DEFAULT_WORK_DAYS] };

function week(
  tasks: Task[],
  opts: { meetings?: Meeting[]; stored?: WeekApproval | null; draft?: WeekDraft; settings?: Hours; todayFree?: boolean } = {},
) {
  const meetings = opts.meetings ?? [];
  const settings = opts.settings ?? SETTINGS;
  // Today's best hours are busy unless a test needs them: otherwise today's plan pulls undated
  // Q2 tasks in as fillers, and those are today's, not the week's.
  const todayMeetings = opts.todayFree ? meetings : [...meetings, meeting(TODAY, settings.bestStart, settings.bestEnd)];
  const today = buildDayPlan({ tasks, meetings: todayMeetings, settings, plan: null, now: NOW });
  return buildWeekPlan({
    tasks,
    meetings,
    settings,
    today,
    stored: opts.stored ?? null,
    draft: opts.draft ?? {},
    now: NOW,
  });
}

const taskSlots = (r: WeekPlanResult) =>
  r.days.flatMap((d) =>
    d.slots.filter((s): s is WeekTaskSlot => s.kind !== 'meeting').map((s) => ({ ...s, date: d.date })),
  );
const where = (r: WeekPlanResult) => taskSlots(r).map((s) => `${s.task.title} ${s.date} ${s.start}-${s.end}`);
const slotOf = (r: WeekPlanResult, t: Task) => taskSlots(r).find((s) => s.task.id === t.id);
const dayOf = (r: WeekPlanResult, t: Task) => slotOf(r, t)?.date;

beforeEach(() => {
  seq = 0;
});

describe('buildWeekPlan', () => {
  it('never proposes a waiting task (S-11)', () => {
    const waiting = q1({ title: 'waiting', dueDate: FRI, waitingFor: 'Anna', followUpOn: THU });
    const mine = q1({ title: 'mine', dueDate: FRI });
    const r = week([waiting, mine]);
    expect(slotOf(r, waiting)).toBeUndefined();
    expect(slotOf(r, mine)).toBeDefined();
  });

  it('covers tomorrow through tomorrow + 6, never today', () => {
    expect(weekPlanDays(NOW)).toEqual([THU, FRI, SAT, '2026-12-27', MON, TUE, WED]);
    const r = week([q1({ title: 'a' })]);
    expect(r.days.map((d) => d.date)).toEqual(weekPlanDays(NOW));
    expect(r.days.map((d) => d.workDay)).toEqual([true, true, false, false, true, true, true]);
    expect(r.days.some((d) => d.date === TODAY)).toBe(false);
  });

  it('gives non-work days no proposed or carried tasks, but shows tasks the owner put there', () => {
    const settings = { ...SETTINGS, workStart: '08:00', workEnd: '09:00', bestStart: '08:00', bestEnd: '09:00' };
    const many = Array.from({ length: 4 }, (_, i) => q2({ title: `q2-${i}`, durationMinutes: 60 }));
    const mine = q4({ title: 'mine', startDate: SAT });
    const r = week([...many, mine], { settings });
    const sat = r.days.find((d) => d.date === SAT);
    expect(sat?.slots.map((s) => (s.kind === 'meeting' ? 'meeting' : s.task.title))).toEqual(['mine']);
    expect(slotOf(r, mine)).toMatchObject({ kind: 'kept', reason: 'Your day' });
    expect(sat?.freeMinutes).toBe(0);
    expect(many.map((t) => dayOf(r, t))).toEqual([THU, FRI, MON, TUE]);
  });

  it('any start date takes a task out of the proposals', () => {
    const started = q1({ title: 'started', startDate: TODAY }); // on Today
    const kept = q1({ title: 'kept', startDate: FRI });
    const later = q1({ title: 'later', startDate: AFTER });
    const r = week([started, kept, later]);
    expect(slotOf(r, started)).toBeUndefined();
    expect(slotOf(r, kept)).toMatchObject({ kind: 'kept', date: FRI });
    expect(slotOf(r, later)).toBeUndefined();
    expect(r.proposals).toEqual([]);
    expect(r.candidateIds).toEqual([]);
  });

  it('a task fixed at a time on a day keeps its time and its time is busy', () => {
    const fixed = q4({ title: 'dentist', startDate: THU, startTime: '08:00', durationMinutes: 60 });
    const a = q1({ title: 'a' });
    const r = week([fixed, a]);
    expect(slotOf(r, fixed)).toMatchObject({ kind: 'kept', fixed: true, start: '08:00', reason: 'At 08:00' });
    expect(slotOf(r, a)).toMatchObject({ date: THU, start: '09:00' });
  });

  it('does not propose a task captured today with no dates (it is on Today)', () => {
    const fresh = q2({ title: 'fresh', capturedAt: new Date(2026, 11, 23, 6, 0).toISOString() });
    const r = week([fresh]);
    expect(slotOf(r, fresh)).toBeUndefined();
    expect(r.candidateIds).toEqual([]);
  });

  it("carries today's overflow onto the first work day first", () => {
    // Today has 08:00–10:00; a 2-hour Q1 fills it, so the Q3 is left over.
    const settings = { ...SETTINGS, workStart: '08:00', workEnd: '10:00', bestStart: '08:00', bestEnd: '10:00' };
    const fill = q1({ title: 'fill', dueDate: TODAY, durationMinutes: 120 });
    const left = q3({ title: 'left', dueDate: TODAY, durationMinutes: 60 });
    const tomorrowQ1 = q1({ title: 'q1', dueDate: THU, durationMinutes: 60 });
    const r = week([fill, left, tomorrowQ1], { settings, todayFree: true });
    expect(slotOf(r, left)).toMatchObject({ kind: 'carried', reason: 'Left from today', date: THU, start: '08:00' });
    expect(slotOf(r, tomorrowQ1)).toMatchObject({ date: THU, start: '09:00' });
    expect(r.proposals).toEqual([{ taskId: tomorrowQ1.id, day: THU }]);
  });

  it('orders Q1, Q2, Q3, Q4; ties by due date, due time, older capture, then id', () => {
    const settings = { ...SETTINGS, bestStart: '16:00', bestEnd: '17:00' };
    const tasks = [
      q4({ title: 'q4', dueDate: FRI }),
      q3({ title: 'q3', dueDate: FRI }),
      q2({ title: 'q2', dueDate: FRI }),
      q1({ title: 'q1-fri', dueDate: FRI }),
      q1({ title: 'q1-thu-none', dueDate: THU }),
      q1({ title: 'q1-thu-noon', dueDate: THU, dueTime: '12:00' }),
      q1({ title: 'q1-thu-noon-old', dueDate: THU, dueTime: '12:00', capturedAt: new Date(2026, 11, 1).toISOString() }),
    ];
    expect(where(week(tasks, { settings }))).toEqual([
      'q1-thu-noon-old 2026-12-24 08:00-08:30',
      'q1-thu-noon 2026-12-24 08:30-09:00',
      'q1-thu-none 2026-12-24 09:00-09:30',
      'q1-fri 2026-12-24 09:30-10:00',
      'q3 2026-12-24 10:00-10:30',
      'q4 2026-12-24 10:30-11:00',
      'q2 2026-12-24 16:00-16:30',
    ]);
  });

  it('fills the earliest day with room: five 1-hour undated Q2 tasks, 3 best hours a day', () => {
    const tasks = Array.from({ length: 5 }, (_, i) => q2({ title: `q2-${i}`, durationMinutes: 60 }));
    const r = week(tasks);
    expect(where(r)).toEqual([
      'q2-0 2026-12-24 08:00-09:00',
      'q2-1 2026-12-24 09:00-10:00',
      'q2-2 2026-12-24 10:00-11:00',
      'q2-3 2026-12-25 08:00-09:00',
      'q2-4 2026-12-25 09:00-10:00',
    ]);
    expect(taskSlots(r)[0]).toMatchObject({ kind: 'proposed', reason: 'Important · best hours' });
  });

  it('a Q2 task due Friday takes best hours on Friday before non-best time tomorrow', () => {
    const blockThu = meeting(THU, '08:00', '11:00');
    const r = week([q2({ title: 'deep', dueDate: FRI, durationMinutes: 60 })], { meetings: [blockThu] });
    expect(where(r)).toEqual(['deep 2026-12-25 08:00-09:00']);
    expect(taskSlots(r)[0].reason).toBe('Due Fri 25');
  });

  it('a task due Thursday at 11:00 placed on Thursday ends by 11:00', () => {
    const r = week([q1({ title: 'report', dueDate: THU, dueTime: '11:00', durationMinutes: 60 })], {
      meetings: [meeting(THU, '08:00', '10:30')],
    });
    // 10:30–11:30 would miss the deadline, and there is no earlier gap.
    expect(where(r)).toEqual([]);
    expect(r.doesntFit.map((t) => t.title)).toEqual(['report']);
    const r2 = week([q1({ title: 'report', dueDate: THU, dueTime: '11:00', durationMinutes: 60 })], {
      meetings: [meeting(THU, '08:00', '09:30')],
    });
    expect(where(r2)).toEqual(['report 2026-12-24 09:30-10:30']);
    expect(taskSlots(r2)[0].reason).toBe('Due Thu 24 by 11:00');
  });

  it("a dated task too big for any gap by its deadline doesn't fit; an undated Q2 is just absent", () => {
    const huge = q1({ title: 'huge', dueDate: FRI, durationMinutes: 600 });
    const undated = q2({ title: 'big', durationMinutes: 240 });
    const r = week([huge, undated]);
    expect(r.doesntFit.map((t) => t.title)).toEqual(['huge']);
    expect(slotOf(r, undated)).toBeUndefined();
    expect(r.candidateIds).toEqual([huge.id, undated.id]);
  });

  it("does not propose tasks filling today's free best hours (they are today's)", () => {
    const filler = q2({ title: 'filler', durationMinutes: 60 });
    const r = week([filler], { todayFree: true });
    expect(slotOf(r, filler)).toBeUndefined();
    expect(r.candidateIds).toEqual([]);
    // With today's best hours taken, the same task is the week's.
    expect(dayOf(week([filler]), filler)).toBe(THU);
  });

  it('never proposes undated Q3/Q4 or tasks due after the window', () => {
    const r = week([q3({ title: 'q3' }), q4({ title: 'q4' }), q1({ title: 'late', dueDate: AFTER })]);
    expect(where(r)).toEqual([]);
    expect(r.candidateIds).toEqual([]);
  });

  it('places undated Q1 at the earliest gap, before undated Q2', () => {
    const r = week([q2({ title: 'q2' }), q1({ title: 'q1' })]);
    expect(where(r)).toEqual(['q1 2026-12-24 08:00-08:30', 'q2 2026-12-24 08:30-09:00']);
  });

  it('only plans undated subtasks when top-level, but dated subtasks are planned', () => {
    const sub = q2({ title: 'sub', parentId: 'p' });
    const datedSub = q1({ title: 'dated', parentId: 'p', dueDate: FRI });
    const r = week([sub, datedSub]);
    expect(slotOf(r, sub)).toBeUndefined();
    expect(dayOf(r, datedSub)).toBe(THU);
  });

  it('draft moves land on the chosen day, over when there is no gap; out goes to Left out', () => {
    const settings = { ...SETTINGS, workStart: '08:00', workEnd: '09:00', bestStart: '08:00', bestEnd: '09:00' };
    const kept = q1({ title: 'kept', startDate: TUE, durationMinutes: 60 });
    const moved = q1({ title: 'moved', dueDate: WED, durationMinutes: 30 });
    const sat = q2({ title: 'sat' });
    const out = q1({ title: 'out', dueDate: FRI });
    const r = week([kept, moved, sat, out], { settings, draft: { [moved.id]: TUE, [sat.id]: SAT, [out.id]: 'out' } });
    const tue = r.days.find((d) => d.date === TUE);
    expect(tue?.unslotted.map((s) => [s.task.title, s.kind, s.reason])).toEqual([['moved', 'moved', 'Moved by you']]);
    expect(tue?.overMinutes).toBe(30);
    expect(slotOf(r, sat)).toMatchObject({ date: SAT, kind: 'moved' });
    expect(r.leftOut.map((t) => t.title)).toEqual(['out']);
    expect(r.proposals).toEqual([
      { taskId: moved.id, day: TUE },
      { taskId: sat.id, day: SAT },
    ]);
  });

  it('ignores a draft day outside the window', () => {
    const a = q1({ title: 'a', dueDate: FRI });
    const r = week([a], { draft: { [a.id]: AFTER } });
    expect(slotOf(r, a)).toMatchObject({ kind: 'proposed', date: THU });
  });

  it('after an approval: unseen candidates are new; stored left-out ones are not placed', () => {
    const seen = q1({ title: 'seen', dueDate: FRI });
    const fresh = q2({ title: 'fresh' });
    const skipped = q1({ title: 'skipped', dueDate: THU });
    const stored: WeekApproval = {
      approvedAt: '2026-12-22T18:00:00Z',
      taskIds: [seen.id, skipped.id],
      leftOut: [skipped.id],
    };
    const r = week([seen, fresh, skipped], { stored });
    expect(r.newTaskIds).toEqual([fresh.id]);
    expect(slotOf(r, fresh)?.isNew).toBe(true);
    expect(slotOf(r, seen)?.isNew).toBe(false);
    expect(r.leftOut.map((t) => t.title)).toEqual(['skipped']);
    expect(needsWeekApproval(r, stored)).toBe(true);

    // Adding a left-out task back plans it again.
    const back = week([seen, fresh, skipped], { stored, draft: { [skipped.id]: 'in' } });
    expect(dayOf(back, skipped)).toBe(THU);
    expect(back.leftOut).toEqual([]);
  });

  it('a left-out choice lasts for the approved week only', () => {
    const skipped = q1({ title: 'skipped', dueDate: FRI });
    const approval = (firstDay: string): WeekApproval => ({
      approvedAt: '2026-12-10T18:00:00Z',
      firstDay,
      taskIds: [skipped.id],
      leftOut: [skipped.id],
    });
    // Approved window Thu 17 – Wed 23 has passed (today is Wed 23, the window starts Thu 24).
    expect(dayOf(week([skipped], { stored: approval('2026-12-17') }), skipped)).toBe(THU);
    // Approved window Fri 18 – Thu 24 still covers tomorrow: still left out.
    expect(week([skipped], { stored: approval('2026-12-18') }).leftOut.map((t) => t.title)).toEqual(['skipped']);
  });

  it('suggests deleting a proposed Q4 task', () => {
    const r = week([q4({ title: 'meh', dueDate: FRI }), q3({ title: 'call', dueDate: FRI })]);
    expect(taskSlots(r).map((s) => s.reason)).toEqual(['Due Fri 25', 'Due Fri 25 · consider deleting']);
  });

  it('plans an undated task of an active project in best hours, and never suggests deleting one (S-25)', () => {
    const paper = { title: 'buy printer paper' };
    expect(where(week([task(paper)]))).toEqual([]);
    expect(where(week([task({ ...paper, inActiveProject: true })]))).toEqual([`buy printer paper ${THU} 08:00-08:30`]);
    const later = { ...paper, dueDate: WED };
    expect(taskSlots(week([task(later)]))[0].reason).toContain('consider deleting');
    expect(taskSlots(week([task({ ...later, inActiveProject: true })]))[0].reason).not.toContain('consider deleting');
  });

  it('needs approval when never approved or anything is proposed or new; not when nothing is left to place', () => {
    const a = q1({ title: 'a', dueDate: FRI });
    expect(needsWeekApproval(week([a]), null)).toBe(true);
    expect(week([a]).newTaskIds).toEqual([]);
    // Seen at the last approval but still proposed (e.g. it didn't fit then): Approve can write it.
    const stored: WeekApproval = { approvedAt: '2026-12-22T18:00:00Z', taskIds: [a.id], leftOut: [] };
    expect(needsWeekApproval(week([a], { stored }), stored)).toBe(true);
    // Planned already (a start date in the window): nothing to approve.
    const planned = { ...a, startDate: THU };
    expect(needsWeekApproval(week([planned], { stored }), stored)).toBe(false);
    // A new task that doesn't fit is shown as new, so approving records it as seen.
    const huge = q1({ title: 'huge', dueDate: THU, durationMinutes: 900 });
    expect(needsWeekApproval(week([planned, huge], { stored }), stored)).toBe(true);
  });

  it('a new task that is not shown (an undated Q2 with no room) is not counted as new', () => {
    const settings = { ...SETTINGS, bestStart: '08:00', bestEnd: '09:00' };
    const fillers = Array.from({ length: 5 }, (_, i) => q2({ title: `f${i}`, durationMinutes: 60 }));
    const extra = q2({ title: 'extra', durationMinutes: 60 });
    const stored: WeekApproval = { approvedAt: '2026-12-22T18:00:00Z', taskIds: fillers.map((t) => t.id), leftOut: [] };
    const r = week([...fillers, extra], { settings, stored });
    expect(slotOf(r, extra)).toBeUndefined();
    expect(r.newTaskIds).toEqual([]);
    expect(r.candidateIds).toContain(extra.id);
  });

  it('proposals and candidateIds match what is shown', () => {
    const a = q1({ title: 'a', dueDate: FRI });
    const b = q2({ title: 'b' });
    const huge = q1({ title: 'huge', dueDate: THU, durationMinutes: 900 });
    const kept = q1({ title: 'kept', startDate: MON });
    const r = week([a, b, huge, kept]);
    const proposed = taskSlots(r).filter((s) => s.kind === 'proposed' || s.kind === 'moved');
    expect(r.proposals).toEqual(proposed.map((s) => ({ taskId: s.task.id, day: s.date })));
    expect([...r.candidateIds].sort()).toEqual([a.id, b.id, huge.id].sort());
  });

  it('reports free minutes per work day after placements', () => {
    const r = week([q1({ title: 'a', dueDate: THU, durationMinutes: 60 })], { meetings: [meeting(THU, '12:00', '13:00')] });
    expect(r.days[0].freeMinutes).toBe(9 * 60 - 120);
    expect(r.days[1].freeMinutes).toBe(9 * 60);
    expect(r.days[0].slots.map((s) => s.kind)).toEqual(['proposed', 'meeting']);
  });
});
