import { parseCapture } from '@/lib/capture-parser';
import { type Folder, type List, listEntity, listKey, listTree, matchList, tasksInList } from '@/lib/lists';
import { overlay } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

const MONDAY = new Date(2026, 11, 14, 10, 0);

const list = (id: string, name: string, over: Partial<List> = {}): List => ({
  id, name, folderId: null, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});
const folder = (id: string, name: string, over: Partial<Folder> = {}): Folder => ({
  id, name, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, rawInput: id, dueDate: null, dueTime: null, important: null, urgent: null, startDate: null,
  startTime: null, durationMinutes: null, listId: null, completedAt: null, deletedAt: null,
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
