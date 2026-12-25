import { addDays, calendarDay, layoutColumns } from '@/lib/calendar-view';
import { buildDayPlan } from '@/lib/day-plan';
import type { Meeting } from '@/lib/meetings';
import type { Task } from '@/lib/tasks';
import { buildWeekPlan } from '@/lib/week-plan';

// Monday 21 Dec 2026, 08:00 device time; work day 08:00-17:00.
const MON = '2026-12-21';
const TUE = '2026-12-22';
const NOW = new Date(2026, 11, 21, 8, 0);
const SETTINGS = { workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00' };
let seq = 0;

function task(over: Partial<Task> = {}): Task {
  seq += 1;
  return {
    id: `t${String(seq).padStart(3, '0')}`, title: `task ${seq}`, rawInput: `task ${seq}`, dueDate: null, dueTime: null,
    important: null, urgent: null, startDate: null, startTime: null, durationMinutes: null, listId: null, tagIds: [],
    parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
    capturedAt: new Date(2026, 11, 20, 9, seq).toISOString(), fieldEditedAt: {}, fieldSource: {}, ...over,
  };
}

function meeting(planDate: string, startsAt: string, endsAt: string, over: Partial<Meeting> = {}): Meeting {
  seq += 1;
  return { id: `m${seq}`, planDate, startsAt, endsAt, title: 'Meeting', source: 'owner', deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over };
}

const summary = (blocks: ReturnType<typeof calendarDay>['blocks']) =>
  blocks.map((b) => `${b.start}-${b.end} ${b.kind === 'meeting' ? 'meeting' : b.task.title}`);

describe('calendarDay', () => {
  it("shows today exactly as the day plan: its slots as blocks and what doesn't fit in the all-day row", () => {
    const tasks = [
      task({ title: 'report', dueDate: MON, important: true, durationMinutes: 60 }),
      task({ title: 'call', startDate: MON, startTime: '13:00' }),
      task({ title: 'huge', dueDate: MON, durationMinutes: 600 }),
    ];
    const meetings = [meeting(MON, '09:00', '10:00')];
    const plan = buildDayPlan({ tasks, meetings, settings: SETTINGS, plan: null, now: NOW });
    const day = calendarDay(MON, { tasks, meetings, plan, now: NOW });
    expect(day.blocks.map((b) => [b.kind, b.start, b.end])).toEqual(plan.slots.map((s) => [s.kind, s.start, s.end]));
    expect(summary(day.blocks)).toEqual(['08:00-09:00 report', '09:00-10:00 meeting', '13:00-13:30 call']);
    expect(day.allDay.map((t) => t.title)).toEqual(['huge']);
  });

  it('shows a future day without planning it: meetings, fixed tasks and the all-day row', () => {
    const tasks = [
      task({ title: 'fixed', startDate: TUE, startTime: '14:00', durationMinutes: 45 }),
      task({ title: 'due', dueDate: TUE }),
      task({ title: 'due at noon', dueDate: TUE, dueTime: '12:00' }),
      task({ title: 'fixed and due', dueDate: TUE, startDate: TUE, startTime: '08:30' }),
      task({ title: 'starts, no time', startDate: TUE }),
      task({ title: 'done', dueDate: TUE, completedAt: '2026-12-21T07:00:00.000Z' }),
      task({ title: 'deleted', startDate: TUE, startTime: '10:00', deletedAt: '2026-12-21T07:00:00.000Z' }),
      task({ title: 'other day', dueDate: MON, startDate: MON, startTime: '09:00' }),
    ];
    const meetings = [
      meeting(TUE, '10:00', '11:00'),
      meeting(TUE, '12:00', '12:30', { deletedAt: '2026-12-21T07:00:00.000Z' }),
      meeting(MON, '09:00', '10:00'),
    ];
    const plan = buildDayPlan({ tasks, meetings, settings: SETTINGS, plan: null, now: NOW });
    const day = calendarDay(TUE, { tasks, meetings, plan, now: NOW });
    // A due time is when the task happens (TickTick), so "due at noon" is a block at noon.
    expect(summary(day.blocks)).toEqual(['08:30-09:00 fixed and due', '10:00-11:00 meeting', '12:00-12:30 due at noon', '14:00-14:45 fixed']);
    expect(day.allDay.map((t) => t.title)).toEqual(['due']);
  });

  it('builds today from tasks too when no plan is given', () => {
    const tasks = [task({ title: 'fixed', startDate: MON, startTime: '15:00' })];
    expect(summary(calendarDay(MON, { tasks, meetings: [], plan: null, now: NOW }).blocks)).toEqual(['15:00-15:30 fixed']);
  });

  it('ends a block running past midnight at 24:00', () => {
    const tasks = [task({ title: 'late', startDate: TUE, startTime: '23:30', durationMinutes: 90 })];
    expect(summary(calendarDay(TUE, { tasks, meetings: [], plan: null, now: NOW }).blocks)).toEqual(['23:30-24:00 late']);
  });
});

describe('layoutColumns', () => {
  const b = (start: string, end: string) => ({ start, end });
  const cols = (blocks: { start: string; end: string }[]) =>
    layoutColumns(blocks).map((p) => `${p.block.start} ${p.column}/${p.columns}`);

  it('gives blocks that do not overlap the full width', () => {
    expect(cols([b('09:00', '10:00'), b('10:00', '11:00')])).toEqual(['09:00 0/1', '10:00 0/1']);
  });

  it('puts overlapping blocks side by side and reuses a freed column', () => {
    expect(cols([b('09:00', '11:00'), b('09:30', '10:00'), b('10:00', '10:30'), b('12:00', '13:00')])).toEqual([
      '09:00 0/2',
      '09:30 1/2',
      '10:00 1/2',
      '12:00 0/1',
    ]);
  });

  it('shares the width across a chain of overlaps', () => {
    expect(cols([b('09:00', '10:00'), b('09:30', '10:30'), b('10:15', '11:00')])).toEqual(['09:00 0/2', '09:30 1/2', '10:15 0/2']);
  });
});

describe('addDays', () => {
  it('crosses months and years', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('calendarDay: planned blocks on future days (S-09)', () => {
  const blocksOf = (day: ReturnType<typeof calendarDay>) =>
    day.blocks.map((b) => `${b.start}-${b.end} ${b.kind === 'meeting' ? 'meeting' : `${b.task.title}${b.kind === 'task' && b.planned ? ' ~' : ''}`}`);

  it('places tasks that start that day into its free time, around meetings and fixed tasks, Q1 before Q2 (best hours)', () => {
    const tasks = [
      task({ title: 'q2', startDate: TUE, important: true, urgent: false, durationMinutes: 60 }),
      task({ title: 'q1', startDate: TUE, important: true, urgent: true, durationMinutes: 60 }),
      task({ title: 'q4', startDate: TUE, important: false, urgent: false }),
      task({ title: 'fixed', startDate: TUE, startTime: '08:00', durationMinutes: 30 }),
    ];
    const meetings = [meeting(TUE, '09:30', '10:00')];
    const day = calendarDay(TUE, { tasks, meetings, plan: null, now: NOW, settings: SETTINGS });
    expect(blocksOf(day)).toEqual([
      '08:00-08:30 fixed',
      '08:30-09:30 q1 ~',
      '09:30-10:00 meeting',
      '10:00-11:00 q2 ~',
      '11:00-11:30 q4 ~',
    ]);
    expect(day.allDay).toEqual([]);
  });

  it('keeps due-only tasks in the all-day row, and planned tasks with no gap there too', () => {
    const tasks = [
      task({ title: 'due only', dueDate: TUE }),
      task({ title: 'huge', startDate: TUE, durationMinutes: 600 }),
    ];
    const day = calendarDay(TUE, { tasks, meetings: [], plan: null, now: NOW, settings: SETTINGS });
    expect(blocksOf(day)).toEqual([]);
    expect(day.allDay.map((t) => t.title)).toEqual(['due only', 'huge']);
  });

  it('keeps a task due at a time that day at its time, as the morning day plan does', () => {
    const tasks = [
      task({ title: 'q1', startDate: TUE, important: true, urgent: true, durationMinutes: 60 }),
      task({ title: 'report', startDate: TUE, dueDate: TUE, dueTime: '09:00', durationMinutes: 60 }),
    ];
    const day = calendarDay(TUE, { tasks, meetings: [], plan: null, now: NOW, settings: SETTINGS });
    expect(blocksOf(day)).toEqual(['08:00-09:00 q1 ~', '09:00-10:00 report']);
  });

  it('places a day exactly as the week plan shows it after approval', () => {
    const tasks = [
      task({ title: 'q2', startDate: TUE, important: true, urgent: false, durationMinutes: 60 }),
      task({ title: 'q1', startDate: TUE, important: true, urgent: true, durationMinutes: 45 }),
      task({ title: 'due 10', startDate: TUE, dueDate: TUE, dueTime: '10:00', durationMinutes: 30 }),
      task({ title: 'q3', startDate: TUE, important: false, urgent: true }),
    ];
    const meetings = [meeting(TUE, '09:00', '09:30')];
    const settings = { ...SETTINGS, workDays: [1, 2, 3, 4, 5] };
    const today = buildDayPlan({ tasks, meetings, settings, plan: null, now: NOW });
    const week = buildWeekPlan({ tasks, meetings, settings, today, stored: null, draft: {}, now: NOW });
    const tue = week.days.find((d) => d.date === TUE);
    const fromWeek = (tue?.slots ?? []).map((s) =>
      s.kind === 'meeting' ? `${s.start}-${s.end} meeting` : `${s.start}-${s.end} ${s.task.title}${s.fixed ? '' : ' ~'}`,
    );
    const day = calendarDay(TUE, { tasks, meetings, plan: today, now: NOW, settings });
    expect(blocksOf(day)).toEqual(fromWeek);
    expect(blocksOf(day)).toContain('10:00-10:30 due 10');
  });

  it('leaves out of a future day a fixed task that is already on Today (overdue)', () => {
    const tasks = [task({ title: 'overdue fixed', startDate: TUE, startTime: '08:00', dueDate: '2026-12-18' })];
    const day = calendarDay(TUE, { tasks, meetings: [], plan: null, now: NOW, settings: SETTINGS });
    expect(day.blocks).toEqual([]);
  });

  it('does not plan today, past days, tasks already on Today, or without settings', () => {
    const tasks = [
      task({ title: 'starts tue', startDate: TUE }),
      task({ title: 'overdue, starts tue', startDate: TUE, dueDate: '2026-12-18' }),
    ];
    const day = calendarDay(TUE, { tasks, meetings: [], plan: null, now: NOW, settings: SETTINGS });
    expect(blocksOf(day)).toEqual(['08:00-08:30 starts tue ~']);
    expect(blocksOf(calendarDay(TUE, { tasks, meetings: [], plan: null, now: NOW }))).toEqual([]);
    const past = calendarDay('2026-12-20', {
      tasks: [task({ title: 'past', startDate: '2026-12-20' })],
      meetings: [],
      plan: null,
      now: NOW,
      settings: SETTINGS,
    });
    expect(past.blocks).toEqual([]);
    const plan = buildDayPlan({ tasks, meetings: [], settings: SETTINGS, plan: null, now: NOW });
    const today = calendarDay(MON, { tasks, meetings: [], plan, now: NOW, settings: SETTINGS });
    expect(today.blocks.every((b) => b.kind !== 'task' || !b.planned)).toBe(true);
  });
});

describe('calendarDay: upcoming occurrences of repeating tasks (S-10)', () => {
  // Live copy due Mon 21 Dec; repeats Mon and Thu.
  const RULE = 'DTSTART:20261221\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH';
  const THU = '2026-12-24';

  it('draws occurrences after the live due date, at the due time or all day', () => {
    const timed = task({ title: 'gym', dueDate: MON, dueTime: '18:00', durationMinutes: 60, repeatRule: RULE });
    const allDay = task({ title: 'bins', dueDate: MON, repeatRule: RULE });
    const day = calendarDay(THU, { tasks: [timed, allDay], meetings: [], plan: null, now: NOW, settings: SETTINGS });
    expect(day.blocks).toEqual([{ kind: 'occurrence', task: timed, start: '18:00', end: '19:00' }]);
    expect(day.upcoming).toEqual([allDay]);
    expect(day.allDay).toEqual([]);
    // Not on a day the rule skips, nor on the live due date itself.
    expect(calendarDay(TUE, { tasks: [timed], meetings: [], plan: null, now: NOW, settings: SETTINGS }).blocks).toEqual([]);
  });

  it('draws none for completion mode, past UNTIL, beyond 60 days, or for a completed task', () => {
    const tasks = [
      task({ dueDate: MON, repeatRule: 'DTSTART:20261221\nRRULE:FREQ=DAILY;INTERVAL=3', repeatFrom: 'completion' }),
      task({ dueDate: MON, repeatRule: 'DTSTART:20261221\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH;UNTIL=20261222' }),
      task({ dueDate: MON, repeatRule: RULE, completedAt: '2026-12-21T07:00:00.000Z' }),
    ];
    expect(calendarDay(THU, { tasks, meetings: [], plan: null, now: NOW, settings: SETTINGS }).upcoming).toEqual([]);
    const daily = task({ dueDate: MON, repeatRule: 'DTSTART:20261221\nRRULE:FREQ=DAILY;INTERVAL=1' });
    expect(calendarDay(addDays(MON, 60), { tasks: [daily], meetings: [], plan: null, now: NOW }).upcoming).toEqual([daily]);
    expect(calendarDay(addDays(MON, 61), { tasks: [daily], meetings: [], plan: null, now: NOW }).upcoming).toEqual([]);
  });

  it('occurrences stay out of the week plan', () => {
    const gym = task({ title: 'gym', dueDate: MON, dueTime: '18:00', repeatRule: RULE });
    const settings = { ...SETTINGS, workDays: [1, 2, 3, 4, 5] };
    const today = buildDayPlan({ tasks: [gym], meetings: [], settings, plan: null, now: NOW });
    const week = buildWeekPlan({ tasks: [gym], meetings: [], settings, today, stored: null, draft: {}, now: NOW });
    const placed = week.days.flatMap((d) => d.slots).filter((s) => 'task' in s && s.task.id === gym.id);
    expect(placed.length).toBeLessThanOrEqual(1);
    expect(week.days.find((d) => d.date === THU)?.slots ?? []).toEqual([]);
  });
});
