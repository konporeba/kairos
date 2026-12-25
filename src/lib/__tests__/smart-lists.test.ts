import type { List } from '@/lib/lists';
import type { Tag } from '@/lib/tags';
import type { Task } from '@/lib/tasks';
import { captureTarget, groupTasks, parseRef, refParam, refTitle, smartCounts, tasksFor, TODAY, trashOf, withSubtasks } from '@/lib/smart-lists';

// Monday 28 Dec 2026, 10:00.
const NOW = new Date(2026, 11, 28, 10, 0);

const list = (id: string, name: string, over: Partial<List> = {}): List => ({ id, name, folderId: null, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over });
const tag = (id: string, name: string): Tag => ({ id, name, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {} }) as Tag;
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, rawInput: id, dueDate: null, dueTime: null, important: null, urgent: null, startDate: null,
  startTime: null, durationMinutes: null, listId: null, tagIds: [], parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
  capturedAt: '2026-12-20T09:00:00.000Z', fieldEditedAt: {}, fieldSource: {}, ...over,
});

const WORK = list('l-work', 'Work');
const OLD = list('l-old', 'Old', { deletedAt: '2026-12-01T00:00:00Z' });
const TASKS = [
  task('overdue', { dueDate: '2026-12-24' }),
  task('today', { dueDate: '2026-12-28', dueTime: '15:00', listId: 'l-work' }),
  task('tomorrow', { dueDate: '2026-12-29', tagIds: ['g-1'] }),
  task('friday', { dueDate: '2027-01-01' }),
  task('later', { dueDate: '2027-02-10' }),
  task('undated', { listId: 'l-work' }),
  task('waiting', { dueDate: '2026-12-29', waitingFor: 'Anna', followUpOn: '2026-12-30' }),
  task('done', { dueDate: '2026-12-28', completedAt: '2026-12-28T08:00:00.000Z' }),
  task('gone', { dueDate: '2026-12-28', deletedAt: '2026-12-28T08:00:00.000Z' }),
];
const ids = (tasks: Task[]) => tasks.map((t) => t.id);

describe('list refs', () => {
  it('round-trips and falls back to Today for unknown or deleted lists', () => {
    const lists = [WORK, OLD];
    const tags = [tag('g-1', 'client')];
    expect(parseRef(refParam({ kind: 'list', id: 'l-work' }), lists, tags)).toEqual({ kind: 'list', id: 'l-work' });
    expect(parseRef('tag:g-1', lists, tags)).toEqual({ kind: 'tag', id: 'g-1' });
    expect(parseRef('week', lists, tags)).toEqual({ kind: 'smart', key: 'week' });
    expect(parseRef('list:l-old', lists, tags)).toEqual(TODAY);
    expect(parseRef('nonsense', lists, tags)).toEqual(TODAY);
    expect(parseRef(undefined, lists, tags)).toEqual(TODAY);
    expect(refTitle({ kind: 'tag', id: 'g-1' }, lists, tags)).toBe('client');
    expect(refTitle({ kind: 'smart', key: 'week' }, lists, tags)).toBe('Next 7 days');
  });

  it('captures into the open list or tag; Tomorrow dates the task', () => {
    expect(captureTarget({ kind: 'list', id: 'l-work' })).toEqual({ listId: 'l-work', tagIds: [], dueTomorrow: false });
    expect(captureTarget({ kind: 'tag', id: 'g-1' })).toEqual({ listId: null, tagIds: ['g-1'], dueTomorrow: false });
    expect(captureTarget({ kind: 'smart', key: 'tomorrow' })).toEqual({ listId: null, tagIds: [], dueTomorrow: true });
  });
});

describe('tasksFor', () => {
  const pick = (key: 'today' | 'tomorrow' | 'week' | 'inbox' | 'all' | 'waiting' | 'completed') => tasksFor({ kind: 'smart', key }, TASKS, [WORK], NOW);

  it('fills the dated smart lists without waiting tasks', () => {
    expect(ids(pick('today').open).sort()).toEqual(['overdue', 'today']);
    expect(ids(pick('today').done)).toEqual(['done']);
    expect(ids(pick('tomorrow').open)).toEqual(['tomorrow']);
    expect(ids(pick('week').open).sort()).toEqual(['friday', 'overdue', 'today', 'tomorrow']);
  });

  it('fills Inbox, All, Waiting for and Completed', () => {
    expect(ids(pick('inbox').open).sort()).toEqual(['friday', 'later', 'overdue', 'tomorrow', 'waiting']);
    expect(pick('all').open).toHaveLength(7);
    expect(ids(pick('waiting').open)).toEqual(['waiting']);
    expect(ids(pick('completed').done)).toEqual(['done']);
  });

  it('fills a list and a tag', () => {
    expect(ids(tasksFor({ kind: 'list', id: 'l-work' }, TASKS, [WORK], NOW).open).sort()).toEqual(['today', 'undated']);
    expect(ids(tasksFor({ kind: 'tag', id: 'g-1' }, TASKS, [WORK], NOW).open)).toEqual(['tomorrow']);
  });

  it('counts the smart lists', () => {
    expect(smartCounts(TASKS, [WORK], NOW)).toEqual({ today: 2, tomorrow: 1, week: 4, inbox: 5, all: 7, waiting: 1 });
  });
});

describe('groupTasks', () => {
  const open = tasksFor({ kind: 'smart', key: 'all' }, TASKS, [WORK], NOW).open;

  it('groups by date in TickTick order', () => {
    const sections = groupTasks(open, 'date', { now: NOW, lists: [WORK] });
    expect(sections.map((s) => [s.title, ids(s.tasks)])).toEqual([
      ['Overdue', ['overdue']],
      ['Today', ['today']],
      ['Tomorrow', ['tomorrow', 'waiting']],
      ['Next 7 days', ['friday']],
      ['Later', ['later']],
      ['No date', ['undated']],
    ]);
    expect(sections[0].tone).toBe('danger');
  });

  it('puts everything not overdue under Today on Today', () => {
    const today = tasksFor(TODAY, [...TASKS, task('started', { startDate: '2026-12-27', dueDate: '2027-01-08' })], [WORK], NOW).open;
    expect(groupTasks(today, 'date', { now: NOW, lists: [WORK], todayOnly: true }).map((s) => [s.title, ids(s.tasks)])).toEqual([
      ['Overdue', ['overdue']],
      ['Today', ['today', 'started']],
    ]);
  });

  it('groups by priority and by list', () => {
    const marked = [task('a', { important: true, urgent: true }), task('b', { important: true }), task('c', { important: false, listId: 'l-work' })];
    expect(groupTasks(marked, 'priority', { now: NOW, lists: [WORK] }).map((s) => [s.key, ids(s.tasks)])).toEqual([
      ['q1', ['a']],
      ['q2', ['b']],
      ['q4', ['c']],
    ]);
    expect(groupTasks(marked, 'list', { now: NOW, lists: [WORK] }).map((s) => [s.title, ids(s.tasks)])).toEqual([
      ['Inbox', ['a', 'b']],
      ['Work', ['c']],
    ]);
    expect(groupTasks([], 'none', { now: NOW, lists: [] })).toEqual([]);
  });
});

describe('Next 7 days by day, and Sort by', () => {
  it('gives each day its own section, overdue first', () => {
    const { open } = tasksFor({ kind: 'smart', key: 'week' }, TASKS, [WORK], NOW);
    const extra = [...open, task('starts-wed', { startDate: '2026-12-30' })];
    expect(groupTasks(extra, 'date', { now: NOW, lists: [WORK], days: true }).map((s) => [s.title, ids(s.tasks)])).toEqual([
      ['Overdue', ['overdue']],
      ['Today', ['today']],
      ['Tomorrow', ['tomorrow']],
      ['Wednesday, 30 Dec', ['starts-wed']],
      ['Friday, 1 Jan', ['friday']],
    ]);
  });

  it('sorts inside a section by priority or title', () => {
    const tasks = [
      task('b', { title: 'banana', dueDate: '2026-12-28' }),
      task('a', { title: 'Apple', dueDate: '2026-12-29' }),
      task('c', { title: 'cherry', dueDate: '2026-12-30', important: true, urgent: true }),
    ];
    const order = (sortBy: 'date' | 'priority' | 'title') => ids(groupTasks(tasks, 'none', { now: NOW, lists: [], sortBy })[0].tasks);
    expect(order('date')).toEqual(['b', 'a', 'c']);
    expect(order('priority')[0]).toBe('c');
    expect(order('title')).toEqual(['a', 'b', 'c']);
  });
});

describe('trashOf', () => {
  it('lists tasks deleted in the last 30 days with the subtasks deleted with them', () => {
    const tasks = [
      task('parent', { deletedAt: '2026-12-27T10:00:05.000Z' }),
      task('child', { parentId: 'parent', deletedAt: '2026-12-27T10:00:04.000Z' }),
      task('child-earlier', { parentId: 'parent', deletedAt: '2026-12-20T10:00:00.000Z' }),
      task('alone', { parentId: 'kept', deletedAt: '2026-12-28T09:00:00.000Z' }),
      task('kept'),
      task('old', { deletedAt: '2026-11-01T00:00:00.000Z' }),
    ];
    expect(trashOf(tasks, NOW).map(({ task: t, subtaskIds }) => [t.id, subtaskIds])).toEqual([
      ['alone', []],
      ['parent', ['child']],
      ['child-earlier', []],
    ]);
  });
});

describe('group by person', () => {
  it('groups waiting tasks by person, late follow-ups marked', () => {
    const waiting = [
      task('w1', { waitingFor: 'Anna', followUpOn: '2026-12-27' }),
      task('w2', { waitingFor: 'Ben', followUpOn: '2027-01-04' }),
      task('w3', { waitingFor: 'anna', followUpOn: '2026-12-30' }),
    ];
    expect(groupTasks(waiting, 'person', { now: NOW, lists: [] }).map((s) => [s.title, s.tone, ids(s.tasks)])).toEqual([
      ['Anna · 1 to follow up', 'danger', ['w1', 'w3']],
      ['Ben', undefined, ['w2']],
    ]);
  });
});

describe('withSubtasks', () => {
  it('nests a subtask under its parent only when the parent is shown', () => {
    const tasks = [task('p'), task('c1', { parentId: 'p' }), task('c2', { parentId: 'elsewhere' })];
    expect(withSubtasks(tasks).map((e) => [e.task.id, ids(e.children)])).toEqual([
      ['p', ['c1']],
      ['c2', []],
    ]);
  });
});
