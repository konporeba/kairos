import { buildDayPlan, taskLength, type TaskSlot } from '@/lib/day-plan';
import {
  buildEstimateIndex,
  differsFromEstimate,
  type Estimate,
  estimateFor,
  estimateLookup,
  MIN_SAMPLES,
} from '@/lib/estimates';
import { overloadOf } from '@/lib/overload';
import { DEFAULT_HOURS, DEFAULT_WORK_DAYS } from '@/lib/settings';
import type { Task } from '@/lib/tasks';
import type { TimeEntry } from '@/lib/time-entries';
import { buildWeekPlan, type WeekTaskSlot } from '@/lib/week-plan';

// Friday 18 Dec 2026, device time.
const TODAY = '2026-12-18';
const NOW = new Date(2026, 11, 18, 7, 0);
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

/** A completed task (completed on day `day` of December) that took `minutes`. */
function done(minutes: number, over: Partial<Task> = {}, day = 10): { task: Task; entry: TimeEntry } {
  const t = task({ completedAt: new Date(Date.UTC(2026, 11, day, 12, seq % 60)).toISOString(), ...over });
  return { task: t, entry: answer(t.id, minutes) };
}

function index(samples: { task: Task; entry: TimeEntry }[], extra: Task[] = []) {
  return buildEstimateIndex([...samples.map((s) => s.task), ...extra], samples.map((s) => s.entry));
}

describe('learned estimates (S-19)', () => {
  it('falls back from series to keyword to list, each needing 3 samples', () => {
    const root = task({ completedAt: '2026-12-01T10:00:00Z' });
    const series = [done(10, { repeatOf: root.id }), done(10, { repeatOf: root.id })];
    const keyword = [done(40, { keywords: ['Plumber'] }), done(45, { keywords: ['plumber'] }), done(60, { keywords: ['PLUMBER '] })];
    const list = [done(90, { listId: 'L1' }), done(90, { listId: 'L1' }), done(90, { listId: 'L1' })];
    const idx = index([...series, ...keyword, ...list], [root]);

    const next = task({ repeatOf: series[1].task.id, keywords: ['plumber'], listId: 'L1' });
    expect(estimateFor(next, idx)).toMatchObject({ minutes: 45, count: 3, basis: { kind: 'keyword', label: 'plumber' } });
    expect(estimateFor(task({ listId: 'L1' }), idx)).toMatchObject({ minutes: 90, basis: { kind: 'list', label: 'L1' } });
    expect(estimateFor(task({ listId: 'L2', keywords: ['other'] }), idx)).toBeNull();

    // A third sample makes the series count, found through the repeat_of chain.
    const third = done(20, { repeatOf: series[0].task.id });
    const withSeries = index([...series, third, ...keyword, ...list], [root]);
    expect(estimateFor(next, withSeries)).toMatchObject({ minutes: 10, count: 3, basis: { kind: 'series' } });
    expect(MIN_SAMPLES).toBe(3);
  });

  it('picks the shared keyword with the most samples', () => {
    const idx = index([
      done(30, { keywords: ['call'] }), done(30, { keywords: ['call'] }), done(30, { keywords: ['call'] }),
      done(60, { keywords: ['Bank'] }), done(60, { keywords: ['bank'] }), done(60, { keywords: ['bank'] }), done(60, { keywords: ['bank'] }),
    ]);
    expect(estimateFor(task({ keywords: ['call', 'BANK'] }), idx)).toMatchObject({ minutes: 60, count: 4, basis: { label: 'BANK' } });
  });

  it('median and quartiles, rounded to 5 minutes and at least 5', () => {
    const odd = index([done(40, { listId: 'A' }), done(45, { listId: 'A' }), done(60, { listId: 'A' })]);
    expect(estimateFor(task({ listId: 'A' }), odd)).toMatchObject({ minutes: 45, low: 45, high: 55, count: 3 });
    const even = index([10, 20, 30, 40].map((m) => done(m, { listId: 'B' })));
    expect(estimateFor(task({ listId: 'B' }), even)).toMatchObject({ minutes: 25, low: 20, high: 35, count: 4 });
    const tiny = index([1, 1, 2].map((m) => done(m, { listId: 'C' })));
    expect(estimateFor(task({ listId: 'C' }), tiny)).toMatchObject({ minutes: 5, low: 5, high: 5 });
  });

  it('uses only the newest 20 samples', () => {
    const old = Array.from({ length: 5 }, () => done(600, { listId: 'W' }, 1));
    const recent = Array.from({ length: 20 }, () => done(30, { listId: 'W' }, 15));
    expect(estimateFor(task({ listId: 'W' }), index([...old, ...recent]))).toMatchObject({ minutes: 30, count: 20 });
  });

  it('leaves out the task itself and deleted or open tasks', () => {
    const samples = [done(30, { listId: 'X' }), done(30, { listId: 'X' }), done(30, { listId: 'X' })];
    const deleted = done(30, { listId: 'X', deletedAt: '2026-12-11T10:00:00Z' });
    const open = task({ listId: 'X' });
    const idx = buildEstimateIndex(
      [...samples.map((s) => s.task), deleted.task, open],
      [...samples.map((s) => s.entry), deleted.entry, answer(open.id, 30)],
    );
    expect(estimateFor(task({ listId: 'X' }), idx)).toMatchObject({ count: 3 });
    expect(estimateFor(samples[0].task, idx)).toBeNull();
  });

  it('a timer total counts when there is no answer', () => {
    const t = task({ listId: 'T', completedAt: '2026-12-10T10:00:00Z' });
    const run: TimeEntry = { ...answer(t.id, 0), kind: 'timer', minutes: null, startedAt: '2026-12-10T09:00:00Z', endedAt: '2026-12-10T09:50:00Z' };
    const others = [done(50, { listId: 'T' }), done(50, { listId: 'T' })];
    const idx = buildEstimateIndex([t, ...others.map((s) => s.task)], [run, ...others.map((s) => s.entry)]);
    expect(estimateFor(task({ listId: 'T' }), idx)).toMatchObject({ minutes: 50, count: 3 });
  });

  it('the "Use N" hint shows when the owner\'s length differs by 15 minutes and 25%', () => {
    const est = (minutes: number): Estimate => ({ minutes, low: minutes, high: minutes, count: 3, basis: { kind: 'list', label: 'L' } });
    expect(differsFromEstimate(45, est(60))).toBe(true);
    expect(differsFromEstimate(50, est(60))).toBe(false);
    expect(differsFromEstimate(35, est(20))).toBe(true);
    expect(differsFromEstimate(80, est(100))).toBe(false);
    expect(differsFromEstimate(null, est(60))).toBe(false);
    expect(differsFromEstimate(15, null)).toBe(false);
  });

  describe('planners', () => {
    const settings = { ...DEFAULT_HOURS, workDays: [...DEFAULT_WORK_DAYS] };
    const est: Estimate = { minutes: 90, low: 60, high: 120, count: 5, basis: { kind: 'list', label: 'L' } };
    const lookup = (t: Task) => (t.durationMinutes ? null : est);

    it('length: the owner\'s, else learned, else 30', () => {
      expect(taskLength(task({ durationMinutes: 15 }), est)).toEqual({ minutes: 15, estimated: false, learned: false });
      expect(taskLength(task(), est)).toEqual({ minutes: 90, estimated: true, learned: true });
      expect(taskLength(task(), null)).toEqual({ minutes: 30, estimated: true, learned: false });
    });

    it('the day plan sizes unsized tasks by the estimate and keeps sized ones', () => {
      const sized = task({ dueDate: TODAY, durationMinutes: 15 });
      const unsized = task({ dueDate: TODAY });
      const slots = (estimates?: (t: Task) => Estimate | null) =>
        buildDayPlan({ tasks: [sized, unsized], meetings: [], settings, plan: null, now: NOW, estimates }).slots.filter(
          (s): s is TaskSlot => s.kind === 'task',
        );
      const by = (list: TaskSlot[], t: Task) => list.find((s) => s.task.id === t.id)!;
      const learned = slots(lookup);
      expect(by(learned, sized)).toMatchObject({ minutes: 15, estimated: false });
      expect(by(learned, unsized)).toMatchObject({ minutes: 90, estimated: true });
      expect(by(slots(), unsized)).toMatchObject({ minutes: 30, estimated: true });
    });

    it('the week plan uses the estimate too', () => {
      const unsized = task({ important: true, urgent: true });
      const sized = task({ important: true, urgent: true, durationMinutes: 15 });
      const dayFull = { ...settings, workEnd: settings.workStart };
      const today = buildDayPlan({ tasks: [], meetings: [], settings: dayFull, plan: null, now: NOW });
      const plan = buildWeekPlan({ tasks: [unsized, sized], meetings: [], settings, today, stored: null, draft: {}, now: NOW, estimates: lookup });
      const all = plan.days.flatMap((d) => d.slots.filter((s): s is WeekTaskSlot => s.kind !== 'meeting'));
      expect(all.find((s) => s.task.id === unsized.id)).toMatchObject({ minutes: 90, estimated: true });
      expect(all.find((s) => s.task.id === sized.id)).toMatchObject({ minutes: 15, estimated: false });
    });

    it('overload counts learned lengths', () => {
      const tasks = [task({ dueDate: TODAY }), task({ dueDate: TODAY })];
      const short = { ...settings, workStart: '09:00', workEnd: '10:00', workDays: [0, 1, 2, 3, 4, 5, 6] };
      const input = { tasks, meetings: [], settings: short, plan: null, now: NOW };
      expect(overloadOf(input).day).toBeNull();
      expect(overloadOf({ ...input, estimates: estimateLookup(buildEstimateIndex([], [])) }).day).toBeNull();
      expect(overloadOf({ ...input, estimates: lookup }).day).not.toBeNull();
    });
  });
});
