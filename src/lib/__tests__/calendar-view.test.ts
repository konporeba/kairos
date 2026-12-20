import { addDays, calendarDay, layoutColumns } from '@/lib/calendar-view';
import { buildDayPlan } from '@/lib/day-plan';
import type { Meeting } from '@/lib/meetings';
import type { Task } from '@/lib/tasks';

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
    parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo',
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
    expect(summary(day.blocks)).toEqual(['08:30-09:00 fixed and due', '10:00-11:00 meeting', '14:00-14:45 fixed']);
    expect(day.allDay.map((t) => t.title)).toEqual(['due at noon', 'due']);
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
