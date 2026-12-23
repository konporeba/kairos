import { taskEntity, type Task } from '@/lib/tasks';
import { defaultFollowUp, followUpFields, followUpLabel, followUpsDue, isWaiting, knownPeople, waitingFields, waitingGroups } from '@/lib/waiting';

const task = (over: Partial<Task> = {}): Task => ({
  id: 't',
  title: 'task',
  rawInput: 'task',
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
  repeatOf: null,
  waitingFor: null,
  followUpOn: null,
  followUpCount: 0,
  followedUpOn: null,
  meetingNoteId: null,
  sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
  capturedAt: '2026-12-20T09:00:00.000Z',
  fieldEditedAt: {},
  fieldSource: {},
  ...over,
});

const TODAY = '2026-12-20';

describe('defaultFollowUp', () => {
  it('is 3 days ahead, the due date when sooner, never before today', () => {
    expect(defaultFollowUp(TODAY, null)).toBe('2026-12-23');
    expect(defaultFollowUp(TODAY, '2026-12-30')).toBe('2026-12-23');
    expect(defaultFollowUp(TODAY, '2026-12-21')).toBe('2026-12-21');
    expect(defaultFollowUp(TODAY, '2026-12-15')).toBe(TODAY);
  });
});

describe('isWaiting', () => {
  it('needs a person on an open, live task', () => {
    expect(isWaiting(task({ waitingFor: 'Anna' }))).toBe(true);
    expect(isWaiting(task())).toBe(false);
    expect(isWaiting(task({ waitingFor: 'Anna', completedAt: '2026-12-20T10:00:00Z' }))).toBe(false);
    expect(isWaiting(task({ waitingFor: 'Anna', deletedAt: '2026-12-20T10:00:00Z' }))).toBe(false);
  });
});

describe('followUpsDue', () => {
  it('lists due and late follow-ups, the latest first', () => {
    const tasks = [
      task({ id: 'a', title: 'today', waitingFor: 'Anna', followUpOn: TODAY }),
      task({ id: 'b', title: 'late', waitingFor: 'Ben', followUpOn: '2026-12-17' }),
      task({ id: 'c', title: 'ahead', waitingFor: 'Cleo', followUpOn: '2026-12-21' }),
      task({ id: 'd', title: 'done', waitingFor: 'Dan', followUpOn: '2026-12-17', completedAt: '2026-12-19T10:00:00Z' }),
      task({ id: 'e', title: 'mine', followUpOn: null }),
    ];
    expect(followUpsDue(tasks, TODAY).map((f) => [f.task.id, f.daysLate])).toEqual([
      ['b', 3],
      ['a', 0],
    ]);
  });
});

describe('waitingGroups', () => {
  it('groups by person ignoring case, late groups first', () => {
    const tasks = [
      task({ id: 'a', title: 'budget', waitingFor: 'Anna', followUpOn: '2026-12-24', capturedAt: '2026-12-01T00:00:00Z' }),
      task({ id: 'b', title: 'report', waitingFor: 'anna', followUpOn: '2026-12-22', capturedAt: '2026-12-02T00:00:00Z' }),
      task({ id: 'c', title: 'invoice', waitingFor: 'Ben', followUpOn: '2026-12-18' }),
      task({ id: 'd', title: 'mine' }),
    ];
    const groups = waitingGroups(tasks, TODAY);
    expect(groups.map((g) => [g.person, g.tasks.map((t) => t.id), g.late])).toEqual([
      ['Ben', ['c'], 1],
      ['Anna', ['b', 'a'], 0],
    ]);
  });
});

describe('knownPeople', () => {
  it('suggests each person once, most recent first, matching what was typed', () => {
    const tasks = [
      task({ id: 'a', waitingFor: 'anna', capturedAt: '2026-12-01T00:00:00Z' }),
      task({ id: 'b', waitingFor: 'Anna', capturedAt: '2026-12-10T00:00:00Z' }),
      task({ id: 'c', waitingFor: 'Ben', capturedAt: '2026-12-05T00:00:00Z' }),
      task({ id: 'd', waitingFor: 'Ania', capturedAt: '2026-12-06T00:00:00Z', deletedAt: '2026-12-07T00:00:00Z' }),
    ];
    expect(knownPeople(tasks)).toEqual(['Anna', 'Ben']);
    expect(knownPeople(tasks, ' an')).toEqual(['Anna']);
  });
});

describe('follow-up fields', () => {
  it('starts waiting with the chosen or default follow-up', () => {
    expect(waitingFields('Anna', TODAY, '2026-12-21')).toEqual({ waiting_for: 'Anna', follow_up_on: '2026-12-21' });
    expect(waitingFields('Anna', TODAY, null, '2027-01-05')).toEqual({ waiting_for: 'Anna', follow_up_on: '2027-01-05' });
  });

  it('counts a follow-up and sets the next one', () => {
    const t = task({ waitingFor: 'Anna', followUpOn: TODAY, followUpCount: 1 });
    expect(followUpFields(t, { kind: 'again', days: 3 }, TODAY)).toEqual({ follow_up_on: '2026-12-23', follow_up_count: 2, followed_up_on: TODAY });
    expect(followUpFields(t, { kind: 'again', on: '2027-01-02' }, TODAY)).toEqual({ follow_up_on: '2027-01-02', follow_up_count: 2, followed_up_on: TODAY });
    expect(followUpFields(t, { kind: 'back' }, TODAY)).toEqual({ waiting_for: null });
    // Back to me moves a past due date to today, so the roll-over never counts the waiting time.
    expect(followUpFields({ ...t, dueDate: '2026-12-15' }, { kind: 'back' }, TODAY)).toEqual({ waiting_for: null, due_date: TODAY });
    expect(followUpFields({ ...t, dueDate: TODAY }, { kind: 'back' }, TODAY)).toEqual({ waiting_for: null });
  });
});

describe('taskEntity (S-11 fields)', () => {
  it('cleans the name and drops a follow-up when not waiting, like the server', () => {
    const cleaned = taskEntity.normalise(task({ waitingFor: '  Anna  ', followUpOn: TODAY, followUpCount: -1 }));
    expect([cleaned.waitingFor, cleaned.followUpOn, cleaned.followUpCount]).toEqual(['Anna', TODAY, 0]);
    const ended = taskEntity.normalise(task({ waitingFor: '   ', followUpOn: TODAY, followUpCount: 2, followedUpOn: TODAY }));
    expect([ended.waitingFor, ended.followUpOn, ended.followUpCount, ended.followedUpOn]).toEqual([null, null, 2, TODAY]);
  });

  it('refuses the AI', () => {
    const t = task({ waitingFor: 'Anna' });
    for (const field of ['waiting_for', 'follow_up_on', 'follow_up_count', 'followed_up_on']) {
      expect(
        taskEntity.mayApply?.(t, field, { id: 'c', entity: 'task', row_id: 't', edited_at: '2026-12-21T00:00:00Z', source: 'ai', fields: { [field]: null } }, { [field]: null }),
      ).toBe(false);
    }
  });

  it('reads rows stored before S-11 as not waiting', () => {
    const old = { ...task() } as Partial<Task>;
    delete old.waitingFor;
    delete old.followUpCount;
    const t = taskEntity.normalise(old as Task);
    expect([t.waitingFor, t.followUpOn, t.followUpCount, t.followedUpOn]).toEqual([null, null, 0, null]);
  });
});

describe('followUpLabel', () => {
  it('says when to follow up, or how late it is', () => {
    const day = (d: string) => `on ${d}`;
    expect(followUpLabel(task({ followUpOn: TODAY }), TODAY, day)).toBe('follow up today');
    expect(followUpLabel(task({ followUpOn: '2026-12-23' }), TODAY, day)).toBe('follow up on 2026-12-23');
    expect(followUpLabel(task({ followUpOn: '2026-12-19' }), TODAY, day)).toBe('1 day late');
    expect(followUpLabel(task({ followUpOn: '2026-12-17' }), TODAY, day)).toBe('3 days late');
  });
});
