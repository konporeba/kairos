import type { List } from '@/lib/lists';
import { matchTask, plain, queryWords, searchTasks } from '@/lib/search';
import type { Tag } from '@/lib/tags';
import type { Task } from '@/lib/tasks';

const NOW = new Date('2026-12-22T10:00:00.000Z');

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, rawInput: id, dueDate: null, dueTime: null, important: null, urgent: null, startDate: null,
  startTime: null, durationMinutes: null, listId: null, tagIds: [], parentId: null, checklist: [], keywords: [], completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null, waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: null, sourceQuote: null, captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
  capturedAt: '2026-12-20T09:00:00.000Z', fieldEditedAt: {}, fieldSource: {}, ...over,
});
const tag = (id: string, name: string, over: Partial<Tag> = {}): Tag =>
  ({ id, name, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over }) as Tag;
const list = (id: string, name: string, over: Partial<List> = {}): List => ({
  id, name, folderId: null, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});

const EMPTY = { tags: [] as Tag[], lists: [] as List[] };
const matches = (t: Task, query: string, context = EMPTY) => matchTask(t, queryWords(query), context);
const ids = (result: { task: Task }[]) => result.map((h) => h.task.id);

describe('normalising', () => {
  it('lowers case and drops accents, including ł', () => {
    expect(plain('Żółty Łódź')).toBe('zolty lodz');
  });

  it('splits a query on punctuation and drops duplicates and empties', () => {
    expect(queryWords('  e-mail, E-MAIL!  ')).toEqual(['e', 'mail']);
    expect(queryWords('   ')).toEqual([]);
    expect(queryWords('—')).toEqual([]);
  });
});

describe('matching', () => {
  it('finds inflected Polish by word prefixes, all words required', () => {
    const t = task('a', { title: 'Umówić serwis piecyka gazowego' });
    expect(matches(t, 'piecyk gaz')).toEqual({ titleHit: true, field: 'title' });
    expect(matches(t, 'piecyk woda')).toBeNull();
  });

  it('ignores accents in both directions', () => {
    expect(matches(task('a', { title: 'Kupić żółty papier' }), 'zolty')).not.toBeNull();
    expect(matches(task('b', { title: 'Wyjazd do Łódź' }), 'LODZ')).not.toBeNull();
    expect(matches(task('c', { title: 'Wyjazd do Lodz' }), 'łódź')).not.toBeNull();
  });

  it('matches word starts only, not the middle of a word', () => {
    expect(matches(task('a', { title: 'Faktura dla X' }), 'aktura')).toBeNull();
  });

  it('splits task text on punctuation', () => {
    expect(matches(task('a', { title: 'Odpisać na e-mail' }), 'mail')).not.toBeNull();
  });

  it('needs every word, which may come from different fields', () => {
    const t = task('a', { title: 'Faktura', rawInput: 'Faktura', tagIds: ['t1'] });
    const context = { tags: [tag('t1', 'Anna')], lists: [] };
    expect(matches(t, 'faktura anna', context)).toEqual({ titleHit: false, field: 'tag' });
    expect(matches(t, 'faktura piotr', context)).toBeNull();
  });

  it('reports where a non-title hit was found', () => {
    expect(matches(task('a', { title: 'x', rawInput: 'jutro dentysta' }), 'dent')).toEqual({ titleHit: false, field: 'capture' });
    expect(matches(task('b', { rawInput: 'b', keywords: ['podatki'] }), 'podat')).toEqual({ titleHit: false, field: 'keywords' });
    expect(
      matches(task('c', { rawInput: 'c', checklist: [{ id: 'i', text: 'Zadzwonić do biura', done: false }] }), 'biur'),
    ).toEqual({ titleHit: false, field: 'checklist' });
    expect(matches(task('d', { rawInput: 'd', notes: 'Kod do bramy: 1234\nhttps://example.com' }), 'bram')).toEqual({ titleHit: false, field: 'notes' });
  });

  it('finds a task by the names of its live attachments (S-15)', () => {
    const at = (id: string, taskId: string, name: string, removedAt: string | null = null) =>
      ({ id, taskId, filePath: `o/${id}`, name, mimeType: 'application/pdf', sizeBytes: 1, removedAt, purgedAt: null, readMode: null, createdAt: null, fieldEditedAt: {}, fieldSource: {} });
    const context = { ...EMPTY, attachments: [at('1', 'a', 'Gwarancja kotła.pdf'), at('2', 'b', 'Faktura.pdf', '2026-12-21T10:00:00.000Z')] };
    expect(matches(task('a'), 'gwarancja kotl', context)).toEqual({ titleHit: false, field: 'attachment' });
    expect(matches(task('b'), 'faktura', context)).toBeNull();
    expect(matches(task('a'), 'gwarancja')).toBeNull();
    expect(ids(searchTasks([task('a'), task('b')], 'kotla', { ...context, now: NOW }).open)).toEqual(['a']);
  });

  it('finds a task by words in its notes, ranked after the capture text', () => {
    const t = task('a', { title: 'Serwis', rawInput: 'serwis jutro', notes: 'Zapytać o kocioł' });
    expect(matches(t, 'kociol')).toEqual({ titleHit: false, field: 'notes' });
    expect(matches(t, 'jutro koc')).toEqual({ titleHit: false, field: 'capture' });
    expect(matches(task('b', { notes: undefined as unknown as string }), 'b')).toEqual({ titleHit: true, field: 'title' });
  });

  it('matches live tag and list names only', () => {
    const t = task('a', { tagIds: ['t1', 't2'], listId: 'l1' });
    const context = { tags: [tag('t1', 'klient'), tag('t2', 'stary', { deletedAt: '2026-12-01T00:00:00.000Z' })], lists: [list('l1', 'Dom')] };
    expect(matches(t, 'klient', context)).toEqual({ titleHit: false, field: 'tag' });
    expect(matches(t, 'dom', context)).toEqual({ titleHit: false, field: 'list' });
    expect(matches(t, 'stary', context)).toBeNull();
    const inDeletedList = task('b', { listId: 'l2' });
    expect(matches(inDeletedList, 'ogrod', { tags: [], lists: [list('l2', 'Ogród', { deletedAt: '2026-12-01T00:00:00.000Z' })] })).toBeNull();
  });

  it('matches nothing without words', () => {
    expect(matches(task('a'), '  ')).toBeNull();
  });
});

describe('searchTasks', () => {
  const context = { ...EMPTY, now: NOW };

  it('keeps deleted tasks and those completed over 7 days ago out; includes subtasks', () => {
    const tasks = [
      task('open', { title: 'faktura open' }),
      task('done', { title: 'faktura done', completedAt: '2026-12-21T10:00:00.000Z' }),
      task('old', { title: 'faktura old', completedAt: '2026-12-14T10:00:00.000Z' }),
      task('gone', { title: 'faktura gone', deletedAt: '2026-12-21T10:00:00.000Z' }),
      task('sub', { title: 'faktura sub', parentId: 'open' }),
    ];
    const result = searchTasks(tasks, 'faktura', context);
    expect(ids(result.open).sort()).toEqual(['open', 'sub']);
    expect(ids(result.completed)).toEqual(['done']);
  });

  it('orders title hits first, then due date soonest with undated last, newest capture, then id', () => {
    const tasks = [
      task('checklist', { title: 'x', rawInput: 'x', dueDate: '2026-12-01', checklist: [{ id: 'i', text: 'faktura', done: false }] }),
      task('undated', { title: 'faktura' }),
      task('late', { title: 'faktura', dueDate: '2026-12-30' }),
      task('older', { title: 'faktura', dueDate: '2026-12-24', capturedAt: '2026-12-10T09:00:00.000Z' }),
      task('b-newer', { title: 'faktura', dueDate: '2026-12-24', capturedAt: '2026-12-19T09:00:00.000Z' }),
      task('a-newer', { title: 'faktura', dueDate: '2026-12-24', capturedAt: '2026-12-19T09:00:00.000Z' }),
    ];
    expect(ids(searchTasks(tasks, 'faktura', context).open)).toEqual(['a-newer', 'b-newer', 'older', 'late', 'undated', 'checklist']);
  });

  it('returns nothing for an empty query', () => {
    expect(searchTasks([task('a')], ' ', context)).toEqual({ open: [], completed: [] });
  });
});
