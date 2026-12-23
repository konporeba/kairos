import { parseCapture } from '@/lib/capture-parser';
import { type Folder, type List, listEntity, listKey, listTree, matchList, tasksInList } from '@/lib/lists';
import { overlay } from '@/lib/sync-model';
import { type Tag, tagCounts, tagsOf, tasksWithTag } from '@/lib/tags';
import {
  checklistOf,
  idSet,
  listTasks,
  liveParent,
  subtasksOf,
  type Task,
  taskEntity,
  todayTasks,
} from '@/lib/tasks';

const MONDAY = new Date(2026, 11, 14, 10, 0);

const list = (id: string, name: string, over: Partial<List> = {}): List => ({
  id, name, folderId: null, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});
const folder = (id: string, name: string, over: Partial<Folder> = {}): Folder => ({
  id, name, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, rawInput: id, dueDate: null, dueTime: null, important: null, urgent: null, startDate: null,
  startTime: null, durationMinutes: null, listId: null, tagIds: [], parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
  capturedAt: '2026-12-14T09:00:00.000Z', fieldEditedAt: {}, fieldSource: {}, ...over,
});

const HOME = list('l-home', 'Home');
const IMPROVE = list('l-imp', 'Home Improvement');
const GONE = list('l-gone', 'Garden', { deletedAt: '2026-12-13T10:00:00.000Z' });
const LISTS = [HOME, IMPROVE, GONE];

describe('~list in capture', () => {
  it('files the task in the named list and removes the word, beside a date', () => {
    const p = parseCapture('call plumber ~home tomorrow', MONDAY, [], LISTS);
    expect(p).toMatchObject({ title: 'call plumber', listId: 'l-home', dueDate: '2026-12-15' });
    expect(p.tokens.map((t) => [t.kind, t.label])).toEqual([
      ['list', 'List: Home'],
      ['date', 'Tomorrow'],
    ]);
  });

  it('matches ignoring case, spaces and hyphens', () => {
    expect(parseCapture('a ~HOME', MONDAY, [], LISTS).listId).toBe('l-home');
    expect(parseCapture('a ~homeimprovement', MONDAY, [], LISTS).listId).toBe('l-imp');
    expect(parseCapture('a ~home-improvement', MONDAY, [], LISTS).listId).toBe('l-imp');
    expect(listKey('Home - Improvement')).toBe('homeimprovement');
  });

  it('leaves an unknown or deleted list in the title', () => {
    expect(parseCapture('a ~nosuchlist', MONDAY, [], LISTS)).toMatchObject({ title: 'a ~nosuchlist', listId: null });
    expect(parseCapture('a ~garden', MONDAY, [], LISTS)).toMatchObject({ title: 'a ~garden', listId: null });
  });

  it('never reads the word after ~ as a date', () => {
    expect(parseCapture('a ~fri', MONDAY, [], LISTS)).toMatchObject({ title: 'a ~fri', dueDate: null });
  });

  it('can be kept as typed, like other chips', () => {
    expect(parseCapture('a ~home', MONDAY, ['list'], LISTS)).toMatchObject({ title: 'a ~home', listId: null });
  });

  it('uses the first of two lists with the same key, by name', () => {
    expect(matchList('home', [list('b', 'home'), list('a', 'Home')])?.id).toBe('a');
  });
});

describe('Inbox and list membership', () => {
  const tasks = [
    task('in-home', { listId: 'l-home' }),
    task('in-gone', { listId: 'l-gone' }),
    task('in-unknown', { listId: 'l-not-synced-yet' }),
    task('no-list'),
    task('done-home', { listId: 'l-home', completedAt: '2026-12-14T09:30:00.000Z' }),
    task('deleted-home', { listId: 'l-home', deletedAt: '2026-12-14T09:30:00.000Z' }),
  ];

  it('the Inbox holds tasks with no list, an unknown list or a deleted list', () => {
    expect(tasksInList(tasks, LISTS, null, MONDAY).open.map((t) => t.id).sort()).toEqual(['in-gone', 'in-unknown', 'no-list']);
  });

  it('a list holds its open and recently completed tasks', () => {
    const { open, completed } = tasksInList(tasks, LISTS, 'l-home', MONDAY);
    expect(open.map((t) => t.id)).toEqual(['in-home']);
    expect(completed.map((t) => t.id)).toEqual(['done-home']);
  });

  it('the tree counts open tasks and puts lists of a deleted or unknown folder outside folders', () => {
    const tree = listTree(
      [folder('f-work', 'Work'), folder('f-old', 'Old', { deletedAt: '2026-12-13T10:00:00.000Z' })],
      [
        list('l-b', 'Budget', { folderId: 'f-work' }),
        list('l-a', 'Admin', { folderId: 'f-work' }),
        list('l-x', 'Orphan', { folderId: 'f-old' }),
        list('l-y', 'Stray', { folderId: 'f-not-synced' }),
        HOME,
        GONE,
      ],
      tasks,
    );
    expect(tree.inbox).toBe(3);
    expect(tree.all).toBe(4);
    expect(tree.folders.map((f) => [f.folder.name, f.lists.map((l) => l.list.name)])).toEqual([['Work', ['Admin', 'Budget']]]);
    expect(tree.loose.map((l) => [l.list.name, l.open])).toEqual([
      ['Home', 1],
      ['Orphan', 0],
      ['Stray', 0],
    ]);
  });
});

describe('list names in the overlay, like the server', () => {
  const change = (rowId: string, editedAt: string, fields: Record<string, unknown>) => ({
    id: `c-${editedAt}`, entity: 'list' as const, row_id: rowId, edited_at: editedAt, source: 'owner' as const, fields,
  });

  it('trims names, keeps the previous name for a blank one, and calls a blank new list Untitled', () => {
    const [renamed] = overlay(listEntity, [HOME], [change('l-home', '2026-12-14T10:00:00.000Z', { name: '  ', colour: 'teal' })]);
    expect(renamed).toMatchObject({ name: 'Home', colour: 'teal' });
    expect(renamed.fieldEditedAt).not.toHaveProperty('name');

    const [trimmed] = overlay(listEntity, [HOME], [change('l-home', '2026-12-14T10:00:00.000Z', { name: ' House ' })]);
    expect(trimmed.name).toBe('House');

    const [created] = overlay(listEntity, [], [change('new', '2026-12-14T10:00:00.000Z', { name: '' })]);
    expect(created.name).toBe('Untitled');
  });
});

describe('#tag in capture', () => {
  const tag = (id: string, name: string, deletedAt: string | null = null) => ({ id, name, deletedAt });
  const TAGS = [tag('t-client', 'Client'), tag('t-old', 'old', '2026-12-13T10:00:00.000Z')];

  it('finds existing tags ignoring case, marks the rest as new, and keeps each once', () => {
    const p = parseCapture('draft offer #client #urgent-ish #CLIENT #urgent-ish fri', MONDAY, [], [], TAGS);
    expect(p.title).toBe('draft offer');
    expect(p.tags).toEqual([
      { id: 't-client', name: 'Client' },
      { id: null, name: 'urgent-ish' },
    ]);
    expect(p.dueDate).toBe('2026-12-18');
    expect(p.tokens.filter((t) => t.kind === 'tag').map((t) => t.label)).toEqual([
      '#Client',
      'New tag: urgent-ish',
      '#Client',
      'New tag: urgent-ish',
    ]);
  });

  it('treats a deleted tag name as new', () => {
    expect(parseCapture('a #old', MONDAY, [], [], TAGS).tags).toEqual([{ id: null, name: 'old' }]);
  });

  it('leaves numbers, #fri and kept chips in the title', () => {
    expect(parseCapture('call #2 back', MONDAY, [], [], TAGS)).toMatchObject({ title: 'call #2 back', tags: [] });
    expect(parseCapture('a #fri', MONDAY, [], [], TAGS)).toMatchObject({ title: 'a', dueDate: null, tags: [{ id: null, name: 'fri' }] });
    expect(parseCapture('a #client', MONDAY, ['tag'], [], TAGS)).toMatchObject({ title: 'a #client', tags: [] });
  });
});

describe('tags on tasks', () => {
  const tg = (id: string, name: string, deletedAt: string | null = null): Tag => ({
    id, name, colour: null, deletedAt, fieldEditedAt: {}, fieldSource: {},
  });
  const TAGS = [tg('a', 'beta'), tg('b', 'Alpha'), tg('gone', 'Gone', '2026-12-13T10:00:00.000Z')];

  it('shows a task\'s live tags by name, hiding unknown and deleted ones', () => {
    expect(tagsOf({ tagIds: ['a', 'unknown', 'gone', 'b'] }, TAGS).map((t) => t.name)).toEqual(['Alpha', 'beta']);
  });

  it('lists the open tasks with a tag and counts them', () => {
    const tasks = [
      task('one', { tagIds: ['a', 'b'] }),
      task('two', { tagIds: ['a'] }),
      task('done', { tagIds: ['a'], completedAt: '2026-12-14T09:30:00.000Z' }),
      task('deleted', { tagIds: ['a'], deletedAt: '2026-12-14T09:30:00.000Z' }),
      task('none'),
    ];
    const { open, completed } = tasksWithTag(tasks, 'a', MONDAY);
    expect(open.map((t) => t.id).sort()).toEqual(['one', 'two']);
    expect(completed.map((t) => t.id)).toEqual(['done']);
    expect(tagCounts(TAGS, tasks).map(({ tag: t, open: n }) => [t.name, n])).toEqual([
      ['Alpha', 1],
      ['beta', 2],
    ]);
  });

  it('keeps a task\'s tags a set of uuids, like the server', () => {
    const a = '0000000a-0000-4000-8000-000000000000';
    const b = '0000000b-0000-4000-8000-000000000000';
    const [t] = overlay(taskEntity, [task('x')], [
      { id: 'c1', entity: 'task', row_id: 'x', edited_at: '2026-12-14T10:00:00.000Z', source: 'owner', fields: { tag_ids: [a, b, a.toUpperCase(), '', 'not-a-uuid'] } },
    ]);
    expect(t.tagIds).toEqual([a, b]);
    expect(idSet(null)).toEqual([]);
  });

  it('keeps a duration in whole positive minutes, like the server', () => {
    const at = (n: number, v: unknown) => ({ id: `d${n}`, entity: 'task' as const, row_id: 'x', edited_at: `2026-12-14T10:0${n}:00.000Z`, source: 'owner' as const, fields: { duration_minutes: v } });
    expect(overlay(taskEntity, [task('x')], [at(1, 44.6)])[0].durationMinutes).toBe(45);
    expect(overlay(taskEntity, [task('x')], [at(2, 0.4)])[0].durationMinutes).toBeNull();
    expect(overlay(taskEntity, [task('x')], [at(3, -5)])[0].durationMinutes).toBeNull();
    expect(overlay(taskEntity, [task('x')], [at(4, 3e12)])[0].durationMinutes).toBeNull();
  });
});

describe('keeping one #word as typed', () => {
  it('drops only that tag, matched like tag names', () => {
    const p = parseCapture('a #client #Home-Office', MONDAY, ['tag:homeoffice'], [], []);
    expect(p).toMatchObject({ title: 'a #Home-Office', tags: [{ id: null, name: 'client' }] });
  });
});

describe('subtasks and checklists', () => {
  const parent = task('p', { title: 'plan offsite' });
  const kids = [
    task('k-today', { parentId: 'p', dueDate: '2026-12-14' }),
    task('k-fri', { parentId: 'p', dueDate: '2026-12-18' }),
    task('k-done', { parentId: 'p', completedAt: '2026-12-14T09:30:00.000Z' }),
    task('k-deleted', { parentId: 'p', deletedAt: '2026-12-14T09:30:00.000Z' }),
  ];
  const orphan = task('orphan', { parentId: 'gone' });
  const ofDeleted = task('of-deleted', { parentId: 'dp' });
  const deletedParent = task('dp', { deletedAt: '2026-12-14T09:00:00.000Z' });
  const all = [parent, ...kids, orphan, ofDeleted, deletedParent];
  const byId = new Map(all.map((t) => [t.id, t]));

  it('subtasks are full tasks: they show on Today and in lists on their own', () => {
    expect(todayTasks(all, MONDAY).map((t) => t.id)).toContain('k-today');
    expect(todayTasks(all, MONDAY).map((t) => t.id)).not.toContain('k-fri');
    expect(listTasks(all, MONDAY).open.map((t) => t.id)).toEqual(expect.arrayContaining(['p', 'k-today', 'k-fri']));
  });

  it('a subtask of an unknown or deleted parent shows as top-level', () => {
    expect(liveParent(kids[0], byId)?.id).toBe('p');
    expect(liveParent(orphan, byId)).toBeNull();
    expect(liveParent(ofDeleted, byId)).toBeNull();
  });

  it('lists a parent\'s subtasks open first, without deleted ones', () => {
    expect(subtasksOf('p', all).map((t) => t.id)).toEqual(['k-today', 'k-fri', 'k-done']);
  });

  it('normalises a self-parent and a checklist that is not an array, like the server', () => {
    const [t] = overlay(taskEntity, [task('x')], [
      { id: 'c1', entity: 'task', row_id: 'x', edited_at: '2026-12-14T10:00:00.000Z', source: 'owner', fields: { parent_id: 'x', checklist: 'nope' } },
    ]);
    expect(t).toMatchObject({ parentId: null, checklist: [] });
  });

  it('reads stored checklists leniently', () => {
    expect(checklistOf([{ id: 'a', text: 'budget', done: true }, { text: 'no id' }, 3, { id: 'b' }])).toEqual([
      { id: 'a', text: 'budget', done: true },
      { id: 'b', text: '', done: false },
    ]);
    expect(checklistOf(null)).toEqual([]);
  });
});
