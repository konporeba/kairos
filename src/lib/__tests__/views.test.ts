import type { List } from '@/lib/lists';
import { quadrantOf } from '@/lib/priority';
import type { Task } from '@/lib/tasks';
import { boardColumns, byQuadrant, openCards, quadrantFields } from '@/lib/views';

// Monday 21 Dec 2026, 10:00 device time.
const NOW = new Date(2026, 11, 21, 10, 0);

const list = (id: string, over: Partial<List> = {}): List => ({
  id, name: id, folderId: null, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, rawInput: id, dueDate: null, dueTime: null, important: null, urgent: null, startDate: null,
  startTime: null, durationMinutes: null, listId: null, tagIds: [], parentId: null, checklist: [], keywords: [],
  completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '', capturedAt: '2026-12-20T09:00:00.000Z', fieldEditedAt: {}, fieldSource: {}, ...over,
});

const HOME = list('l-home');
const WORK = list('l-work');
const GONE = list('l-gone', { deletedAt: '2026-12-19T10:00:00.000Z' });
const LISTS = [HOME, WORK, GONE];
const ids = (cards: { task: Task }[]) => cards.map((c) => c.task.id);

describe('openCards', () => {
  it('keeps open, non-deleted parent tasks and counts their live subtasks', () => {
    const tasks = [
      task('p'),
      task('s1', { parentId: 'p' }),
      task('s2', { parentId: 'p', completedAt: '2026-12-20T10:00:00.000Z' }),
      task('s3', { parentId: 'p', deletedAt: '2026-12-20T10:00:00.000Z' }),
      task('done', { completedAt: '2026-12-20T10:00:00.000Z' }),
      task('gone', { deletedAt: '2026-12-20T10:00:00.000Z' }),
    ];
    const cards = openCards(tasks, LISTS, 'all');
    expect(ids(cards)).toEqual(['p']);
    expect(cards[0].subtasks).toEqual({ done: 1, total: 2 });
  });

  it('shows a subtask as its own card when its parent is deleted or unknown', () => {
    const tasks = [
      task('p', { deletedAt: '2026-12-20T10:00:00.000Z' }),
      task('orphan', { parentId: 'p' }),
      task('stray', { parentId: 'missing' }),
    ];
    expect(ids(openCards(tasks, LISTS, 'all'))).toEqual(['orphan', 'stray']);
  });

  it('filters by list; unknown or deleted lists count as Inbox', () => {
    const tasks = [
      task('home', { listId: 'l-home' }),
      task('work', { listId: 'l-work' }),
      task('none'),
      task('deleted-list', { listId: 'l-gone' }),
      task('unknown-list', { listId: 'l-x' }),
    ];
    expect(ids(openCards(tasks, LISTS, 'l-home'))).toEqual(['home']);
    expect(ids(openCards(tasks, LISTS, 'inbox'))).toEqual(['none', 'deleted-list', 'unknown-list']);
    expect(ids(openCards(tasks, LISTS, 'all'))).toHaveLength(5);
  });
});

describe('byQuadrant', () => {
  it('puts each card in the quadrant its badge shows', () => {
    const tasks = [
      task('q1', { important: true, dueDate: '2026-12-21' }),
      task('q2', { important: true, dueDate: '2027-01-10' }),
      task('q3', { urgent: true }),
      task('q4'),
      task('overdue-q3', { dueDate: '2026-12-18' }),
    ];
    const groups = byQuadrant(openCards(tasks, LISTS, 'all'), NOW);
    for (const q of [1, 2, 3, 4] as const) {
      for (const c of groups[q]) expect(quadrantOf(c.task, NOW).quadrant).toBe(q);
    }
    expect(ids(groups[1])).toEqual(['q1']);
    expect(ids(groups[2])).toEqual(['q2']);
    expect(ids(groups[3])).toEqual(['overdue-q3', 'q3']);
    expect(ids(groups[4])).toEqual(['q4']);
  });

  it('orders by due date (undated last), timed first, then capture', () => {
    const tasks = [
      task('undated'),
      task('later', { dueDate: '2027-02-01' }),
      task('untimed', { dueDate: '2027-01-15' }),
      task('timed', { dueDate: '2027-01-15', dueTime: '09:00' }),
      task('undated-early', { capturedAt: '2026-12-19T09:00:00.000Z' }),
    ];
    expect(ids(byQuadrant(openCards(tasks, LISTS, 'all'), NOW)[4])).toEqual([
      'timed',
      'untimed',
      'later',
      'undated-early',
      'undated',
    ]);
  });
});

describe('quadrantFields', () => {
  it('writes both marks explicitly', () => {
    expect(quadrantFields(1)).toEqual({ important: true, urgent: true });
    expect(quadrantFields(2)).toEqual({ important: true, urgent: false });
    expect(quadrantFields(3)).toEqual({ important: false, urgent: true });
    expect(quadrantFields(4)).toEqual({ important: false, urgent: false });
  });

  it('moves a task due tomorrow to Q2 and Q4 (no longer urgent by date)', () => {
    const due = task('due', { dueDate: '2026-12-22' });
    expect(quadrantOf(due, NOW).quadrant).toBe(3);
    for (const q of [1, 2, 3, 4] as const) {
      expect(quadrantOf({ ...due, ...quadrantFields(q) }, NOW).quadrant).toBe(q);
    }
  });
});

describe('boardColumns', () => {
  it('splits open cards by status, each column by quadrant', () => {
    const tasks = [
      task('todo-q4'),
      task('todo-q1', { important: true, urgent: true }),
      task('doing', { boardStatus: 'doing' }),
      task('sub', { parentId: 'doing', boardStatus: 'doing' }),
    ];
    const cols = boardColumns(tasks, LISTS, 'all', NOW);
    expect(ids(cols.todo)).toEqual(['todo-q1', 'todo-q4']);
    expect(ids(cols.doing)).toEqual(['doing']);
    expect(cols.doing[0].subtasks).toEqual({ done: 0, total: 1 });
    expect(cols.done).toEqual([]);
  });

  it('Done holds parent tasks completed in the last 7 device days, newest first, whatever their status', () => {
    const at = (d: number, h = 12) => new Date(2026, 11, d, h).toISOString();
    const tasks = [
      task('today', { completedAt: at(21, 9), boardStatus: 'doing' }),
      task('six-days-ago', { completedAt: at(15, 0) }),
      task('seven-days-ago', { completedAt: at(14, 23) }),
      task('yesterday', { completedAt: at(20) }),
      task('done-sub', { parentId: 'open', completedAt: at(21) }),
      task('open'),
      task('deleted', { completedAt: at(21), deletedAt: at(21) }),
    ];
    const cols = boardColumns(tasks, LISTS, 'all', NOW);
    expect(ids(cols.done)).toEqual(['today', 'yesterday', 'six-days-ago']);
    expect(ids(cols.todo)).toEqual(['open']);
    expect(cols.todo[0].subtasks).toEqual({ done: 1, total: 1 });
  });

  it('uses the shared list filter for every column', () => {
    const tasks = [
      task('home-doing', { listId: 'l-home', boardStatus: 'doing' }),
      task('work-doing', { listId: 'l-work', boardStatus: 'doing' }),
      task('home-done', { listId: 'l-home', completedAt: new Date(2026, 11, 21, 9).toISOString() }),
    ];
    const cols = boardColumns(tasks, LISTS, 'l-home', NOW);
    expect(ids(cols.doing)).toEqual(['home-doing']);
    expect(ids(cols.done)).toEqual(['home-done']);
  });
});
