import type { Change, Source } from '@/lib/sync-model';
import {
  applyChanges,
  formatDue,
  formatDuration,
  isCurrentTask,
  listTasks,
  localDay,
  startedToday,
  type Task,
  taskEntity,
  taskFromRow,
  todayTasks,
} from '@/lib/tasks';

// Device-local times. 2026-12-14 is a Monday.
const at = (d: number, h = 10, min = 0, m = 12) => new Date(2026, m - 1, d, h, min).toISOString();
const NOW = new Date(2026, 11, 14, 12, 0);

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
    capturedAt: at(14, 9),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

const ids = (tasks: Task[]) => tasks.map((t) => t.title);

describe('todayTasks', () => {
  it('leaves out open waiting tasks, keeps them once done (S-11)', () => {
    const waiting = task({ title: 'waiting', dueDate: '2026-12-14', waitingFor: 'Anna', followUpOn: '2026-12-14', capturedAt: at(1) });
    const got = task({ title: 'got', dueDate: '2026-12-14', waitingFor: 'Anna', completedAt: NOW.toISOString(), capturedAt: at(1) });
    const mine = task({ title: 'mine', dueDate: '2026-12-14', capturedAt: at(1) });
    expect(ids(todayTasks([waiting, got, mine], NOW))).toEqual(['mine', 'got']);
  });

  it('includes an undated task captured today and excludes one captured yesterday', () => {
    const today = task({ title: 'today' });
    const yesterday = task({ title: 'yesterday', capturedAt: at(13, 9) });
    expect(ids(todayTasks([today, yesterday], NOW))).toEqual(['today']);
  });

  it('includes overdue and due-today tasks, not future ones', () => {
    const overdue = task({ title: 'overdue', dueDate: '2026-12-10', capturedAt: at(1) });
    const due = task({ title: 'due', dueDate: '2026-12-14', capturedAt: at(1) });
    const future = task({ title: 'future', dueDate: '2026-12-15' });
    expect(ids(todayTasks([future, due, overdue], NOW))).toEqual(['overdue', 'due']);
  });

  it('counts a capture at 23:50 as yesterday when viewed at 00:10', () => {
    const late = task({ title: 'late', capturedAt: at(13, 23, 50) });
    expect(todayTasks([late], new Date(2026, 11, 14, 0, 10))).toEqual([]);
    expect(ids(todayTasks([late], new Date(2026, 11, 13, 23, 55)))).toEqual(['late']);
  });

  it('orders by quadrant, then overdue first, timed before untimed, capture order; completed today last', () => {
    const tasks = [
      task({ title: 'done today', dueDate: '2026-12-14', completedAt: at(14, 11), important: true, urgent: true }),
      task({ title: 'untimed not important', dueDate: '2026-12-14', important: false, capturedAt: at(14, 8) }),
      task({ title: 'untimed q1', dueDate: '2026-12-14', important: true, urgent: true, capturedAt: at(14, 9) }),
      task({ title: 'undated q1 later', important: true, urgent: true, capturedAt: at(14, 10) }),
      task({ title: 'undated q2', important: true, capturedAt: at(14, 7) }),
      task({ title: 'timed 15:00', dueDate: '2026-12-14', dueTime: '15:00' }),
      task({ title: 'timed 09:00', dueDate: '2026-12-14', dueTime: '09:00' }),
      task({ title: 'overdue newer', dueDate: '2026-12-12' }),
      task({ title: 'overdue older', dueDate: '2026-12-01' }),
      task({ title: 'undated q4', capturedAt: at(14, 6) }),
    ];
    expect(ids(todayTasks(tasks, NOW))).toEqual([
      'untimed q1',
      'undated q1 later',
      'undated q2',
      'overdue older',
      'overdue newer',
      'timed 09:00',
      'timed 15:00',
      'untimed not important',
      'undated q4',
      'done today',
    ]);
  });

  it('an urgency override moves a task due today out of the urgent quadrants', () => {
    const tasks = [
      task({ title: 'not urgent', dueDate: '2026-12-14', urgent: false, capturedAt: at(14, 8) }),
      task({ title: 'auto urgent', dueDate: '2026-12-14', capturedAt: at(14, 9) }),
    ];
    expect(ids(todayTasks(tasks, NOW))).toEqual(['auto urgent', 'not urgent']);
  });

  it('shows tasks whose start date has arrived, even when due later', () => {
    const started = task({ title: 'started', startDate: '2026-12-14', dueDate: '2026-12-21' });
    const startedEarlier = task({ title: 'started earlier', startDate: '2026-12-10' });
    const startsTomorrow = task({ title: 'starts tomorrow', startDate: '2026-12-15', dueDate: '2026-12-21' });
    const undatedStartsLater = task({ title: 'captured today, starts later', startDate: '2026-12-16', capturedAt: at(14, 9) });
    expect(ids(todayTasks([started, startedEarlier, startsTomorrow, undatedStartsLater], NOW)).sort()).toEqual([
      'started',
      'started earlier',
    ]);
    expect(startedToday(started, NOW)).toBe(true);
    expect(startedToday(task({ startDate: '2026-12-10', dueDate: '2026-12-14' }), NOW)).toBe(false); // due today: that's why
  });

  it('treats tasks stored by an older release (no new fields) like unmarked, unstarted tasks', () => {
    const old = { ...task({ title: 'old', capturedAt: at(14, 9) }) } as Record<string, unknown>;
    for (const k of ['important', 'urgent', 'startDate', 'startTime', 'durationMinutes']) delete old[k];
    expect(ids(todayTasks([old as never], NOW))).toEqual(['old']);
  });

  it('drops deleted tasks and tasks completed before today', () => {
    const deleted = task({ deletedAt: at(14, 11) });
    const doneYesterday = task({ dueDate: '2026-12-13', completedAt: at(13, 18) });
    expect(todayTasks([deleted, doneYesterday], NOW)).toEqual([]);
  });
});

describe('listTasks', () => {
  it('orders open tasks by due date (undated last), quadrant, newest capture', () => {
    const tasks = [
      task({ title: 'undated old', capturedAt: at(1) }),
      task({ title: 'undated new', capturedAt: at(13) }),
      task({ title: 'later', dueDate: '2026-12-20' }),
      task({ title: 'soon low', dueDate: '2026-12-15', important: false }),
      task({ title: 'soon high', dueDate: '2026-12-15', important: true }),
    ];
    expect(ids(listTasks(tasks, NOW).open)).toEqual(['soon high', 'soon low', 'later', 'undated new', 'undated old']);
  });

  it('groups tasks completed in the last 7 days, newest first, and hides older ones', () => {
    const tasks = [
      task({ title: 'done 2 days ago', completedAt: at(12) }),
      task({ title: 'done today', completedAt: at(14, 11) }),
      task({ title: 'done 8 days ago', completedAt: at(6) }),
      task({ title: 'deleted', completedAt: at(14, 11), deletedAt: at(14, 11) }),
    ];
    const { open, completed } = listTasks(tasks, NOW);
    expect(open).toEqual([]);
    expect(ids(completed)).toEqual(['done today', 'done 2 days ago']);
  });
});

describe('applyChanges', () => {
  const change = (
    taskId: string,
    editedAt: string,
    fields: Change['fields'],
    source: Source = 'owner',
    id = `c-${editedAt}`,
  ): Change => ({ id, entity: 'task', row_id: taskId, edited_at: editedAt, source, fields });

  it('creates a task from a capture change and marks it pending', () => {
    const [created] = applyChanges([], [
      change('new', at(14, 10), { title: 'buy milk', raw_input: 'buy milk', captured_at: at(14, 10) }),
    ]);
    expect(created).toMatchObject({ id: 'new', title: 'buy milk', dueDate: null, pending: true });
  });

  it('lets a pending change win over the snapshot, and leaves other tasks untouched', () => {
    const a = task({ title: 'a', fieldEditedAt: { title: at(14, 9) } });
    const b = task({ title: 'b' });
    const result = applyChanges([a, b], [change(a.id, at(14, 10), { title: 'a edited', due_date: '2026-12-20' })]);
    expect(result.find((t) => t.id === a.id)).toMatchObject({ title: 'a edited', dueDate: '2026-12-20', pending: true });
    expect(result.find((t) => t.id === b.id)).toMatchObject({ title: 'b', pending: false });
  });

  it('lets an owner edit beat an AI-set value even when it carries an older stamp (review F3)', () => {
    const a = task({
      listId: 'L-ai',
      fieldEditedAt: { captured_at: at(14, 9), list_id: at(14, 11) },
      fieldSource: { captured_at: 'owner', list_id: 'ai' },
    });
    const [result] = applyChanges([a], [change(a.id, at(14, 10), { list_id: 'L-mine' })]);
    expect(result).toMatchObject({ listId: 'L-mine', fieldSource: { list_id: 'owner' } });
  });

  it('does not let a re-sent capture undo the AI\'s title fix (review F3)', () => {
    const a = task({
      title: 'Call Bob',
      fieldEditedAt: { captured_at: at(14, 9), title: at(14, 9, 1) },
      fieldSource: { captured_at: 'owner', title: 'ai' },
    });
    const [result] = applyChanges([a], [change(a.id, at(14, 9), { title: 'call bob', raw_input: 'call bob', captured_at: at(14, 9) })]);
    expect(result.title).toBe('Call Bob');
  });

  it('lets an offline due-date edit made before the nightly roll-over win, like the server (S-06)', () => {
    const rolled = task({
      dueDate: '2026-12-19',
      fieldEditedAt: { captured_at: at(14, 9), due_date: at(19, 0, 5) },
      fieldSource: { captured_at: 'owner', due_date: 'ai' },
    });
    const [result] = applyChanges([rolled], [change(rolled.id, at(18, 22), { due_date: '2026-12-20' })]);
    expect(result).toMatchObject({ dueDate: '2026-12-20', fieldSource: { due_date: 'owner' } });
  });

  it('ignores a change older than the field\'s last edit, like the server', () => {
    const a = task({ title: 'newer', fieldEditedAt: { title: at(14, 11) } });
    const [result] = applyChanges([a], [change(a.id, at(14, 10), { title: 'older' })]);
    expect(result).toMatchObject({ title: 'newer', pending: true });
  });

  it('applies changes in order; a later completion undo wins', () => {
    const a = task();
    const [result] = applyChanges([a], [
      change(a.id, at(14, 10), { completed_at: at(14, 10) }),
      change(a.id, at(14, 10, 1), { completed_at: null }),
    ]);
    expect(result.completedAt).toBeNull();
  });

  it('clears the time when the date ends up empty, like the server', () => {
    const a = task({ dueDate: '2026-12-15', dueTime: '15:00', fieldEditedAt: { due_date: at(14, 9), due_time: at(14, 9) } });
    const [result] = applyChanges([a], [
      change(a.id, at(14, 10), { due_date: null, due_time: null }),
      change(a.id, at(14, 11), { due_time: '16:00' }),
    ]);
    expect(result).toMatchObject({ dueDate: null, dueTime: null });
  });

  it('skips an update for a task that is not in the snapshot', () => {
    expect(applyChanges([], [change('gone', at(14, 10), { deleted_at: null })])).toEqual([]);
  });

  it('records who set each field, on create and on update', () => {
    const [created] = applyChanges([], [
      change('new', at(14, 10), { title: 'buy milk', raw_input: 'buy milk', captured_at: at(14, 10) }),
      change('new', at(14, 11), { due_date: '2026-12-15' }, 'ai'),
    ]);
    expect(created.fieldSource).toEqual({ title: 'owner', raw_input: 'owner', captured_at: 'owner', due_date: 'ai' });
  });

  it('never lets an ai change overwrite a field the owner set, like the server', () => {
    const a = task({ title: 'mine', fieldEditedAt: { title: at(14, 9) }, fieldSource: { title: 'owner' } });
    const [result] = applyChanges([a], [change(a.id, at(14, 10), { title: 'theirs', due_date: '2026-12-16' }, 'ai')]);
    expect(result).toMatchObject({ title: 'mine', dueDate: '2026-12-16', fieldSource: { title: 'owner', due_date: 'ai' } });
  });

  it('lets the ai overwrite its own field, and the owner overwrite the ai', () => {
    const a = task({
      dueDate: '2026-12-15',
      important: false,
      fieldEditedAt: { due_date: at(14, 9), important: at(14, 9) },
      fieldSource: { due_date: 'ai', important: 'ai' },
    });
    const [result] = applyChanges([a], [
      change(a.id, at(14, 10), { due_date: '2026-12-16' }, 'ai'),
      change(a.id, at(14, 11), { important: true }, 'owner'),
    ]);
    expect(result).toMatchObject({ dueDate: '2026-12-16', important: true, fieldSource: { due_date: 'ai', important: 'owner' } });
  });
  it('lets the ai correct a title still exactly as captured, but not one the owner edited (S-04)', () => {
    const captured = task({
      title: 'call bob re invoce',
      fieldEditedAt: { title: at(14, 9), captured_at: at(14, 9) },
      fieldSource: { title: 'owner', captured_at: 'owner' },
    });
    const [fixed] = applyChanges([captured], [change(captured.id, at(14, 10), { title: 'Call Bob about the invoice' }, 'ai')]);
    expect(fixed).toMatchObject({ title: 'Call Bob about the invoice', fieldSource: { title: 'ai' } });

    const [kept] = applyChanges([captured], [
      change(captured.id, at(14, 10), { title: 'call bob about the invoice' }, 'owner'),
      change(captured.id, at(14, 11), { title: 'Call Bob about the invoice' }, 'ai'),
    ]);
    expect(kept).toMatchObject({ title: 'call bob about the invoice', fieldSource: { title: 'owner' } });
  });

  it('never lets an ai change empty a date whose time the owner set (review F5), like the server', () => {
    const a = task({
      dueDate: '2026-12-20',
      dueTime: '10:00',
      startDate: '2026-12-19',
      startTime: '08:00',
      fieldEditedAt: { due_date: at(14, 9), due_time: at(14, 9), start_date: at(14, 9), start_time: at(14, 9) },
      fieldSource: { due_date: 'ai', due_time: 'owner', start_date: 'ai', start_time: 'owner' },
    });
    const [result] = applyChanges([a], [change(a.id, at(14, 10), { due_date: null, start_date: null }, 'ai')]);
    expect(result).toMatchObject({ dueDate: '2026-12-20', dueTime: '10:00', startDate: '2026-12-19', startTime: '08:00' });

    const aiTime = task({ ...a, id: 'ai-time', fieldSource: { due_date: 'ai', due_time: 'ai' } });
    const [cleared] = applyChanges([aiTime], [change(aiTime.id, at(14, 10), { due_date: null }, 'ai')]);
    expect(cleared).toMatchObject({ dueDate: null, dueTime: null });
  });

  it('keeps keywords as a set: trimmed, unique ignoring case, strings only, like the server', () => {
    const [created] = applyChanges([], [
      change('kw', at(14, 10), {
        title: 'x',
        raw_input: 'x',
        captured_at: at(14, 10),
        keywords: [' Invoice ', 'invoice', '', 5, 'Bob'] as never,
      }),
    ]);
    expect(created.keywords).toEqual(['Invoice', 'Bob']);
  });
});

describe('phase 2 fields in the overlay', () => {
  const change = (taskId: string, editedAt: string, fields: Change['fields'], id = `c-${editedAt}`): Change => ({
    id, entity: 'task', row_id: taskId, edited_at: editedAt, source: 'owner', fields,
  });

  it('clears the start time with the start date and drops a non-positive duration, like the server', () => {
    const a = task({ startDate: '2026-12-15', startTime: '09:00', durationMinutes: 30 });
    const [result] = applyChanges([a], [change(a.id, at(14, 10), { start_date: null, duration_minutes: 0 })]);
    expect(result).toMatchObject({ startDate: null, startTime: null, durationMinutes: null });
  });
});

describe('board status (S-08)', () => {
  const change = (taskId: string, editedAt: string, fields: Change['fields'], source: Source = 'owner'): Change => ({
    id: `c-${editedAt}-${source}`, entity: 'task', row_id: taskId, edited_at: editedAt, source, fields,
  });
  const row = { id: 'x', title: 'x', raw_input: 'x', due_date: null, due_time: null, completed_at: null, deleted_at: null, captured_at: at(14), field_edited_at: null };

  it('reads todo when the row has none or an unknown value, doing when it says so', () => {
    expect(taskFromRow(row).boardStatus).toBe('todo');
    expect(taskFromRow({ ...row, board_status: 'odd' }).boardStatus).toBe('todo');
    expect(taskFromRow({ ...row, board_status: 'doing' }).boardStatus).toBe('doing');
  });

  it('a capture is todo unless it says otherwise', () => {
    const [created] = applyChanges([], [change('n', at(14, 10), { title: 'a', raw_input: 'a', captured_at: at(14, 10) })]);
    expect(created.boardStatus).toBe('todo');
  });

  it('a task stored before S-08 (no status) reads as todo', () => {
    const old = { ...task(), boardStatus: undefined } as unknown as Task;
    expect(taskEntity.normalise(old).boardStatus).toBe('todo');
    const doing = task({ boardStatus: 'doing' });
    expect(taskEntity.normalise(doing)).toBe(doing);
  });

  it('an owner change sets it; an AI change never does', () => {
    const t = task();
    expect(applyChanges([t], [change(t.id, at(14, 10), { board_status: 'doing' })])[0].boardStatus).toBe('doing');
    expect(applyChanges([t], [change(t.id, at(14, 10), { board_status: 'doing' }, 'ai')])[0].boardStatus).toBe('todo');
  });
});

describe('reminders (S-10)', () => {
  const change = (taskId: string, editedAt: string, fields: Change['fields'], source: Source = 'owner'): Change => ({
    id: `c-${editedAt}-${source}`, entity: 'task', row_id: taskId, edited_at: editedAt, source, fields,
  });
  const row = { id: 'x', title: 'x', raw_input: 'x', due_date: '2027-01-15', due_time: null, completed_at: null, deleted_at: null, captured_at: at(14), field_edited_at: null };

  it('reads clean reminders from the row; none without a due date or on older rows', () => {
    expect(taskFromRow({ ...row, reminders: [{ minutes: 15 }, { minutes: 7 }] }).reminders).toEqual([{ minutes: 15 }]);
    expect(taskFromRow({ ...row, due_date: null, reminders: [{ minutes: 15 }] }).reminders).toEqual([]);
    expect(taskFromRow(row).reminders).toEqual([]);
  });

  it('an owner change sets them; an AI change never does', () => {
    const t = task({ dueDate: '2027-01-15' });
    expect(applyChanges([t], [change(t.id, at(14, 10), { reminders: [{ minutes: 0 }] })])[0].reminders).toEqual([{ minutes: 0 }]);
    expect(applyChanges([t], [change(t.id, at(14, 10), { reminders: [{ minutes: 0 }] }, 'ai')])[0].reminders).toEqual([]);
  });

  it('clearing the due date clears them; older device rows get none', () => {
    const t = task({ dueDate: '2027-01-15', reminders: [{ minutes: 0 }] });
    expect(applyChanges([t], [change(t.id, at(14, 10), { due_date: null })])[0].reminders).toEqual([]);
    const old = { ...task({ dueDate: '2027-01-15' }), reminders: undefined } as unknown as Task;
    expect(taskEntity.normalise(old).reminders).toEqual([]);
    const same = task({ dueDate: '2027-01-15', reminders: [{ minutes: 5 }] });
    expect(taskEntity.normalise(same)).toBe(same);
  });
});

describe('project (S-25)', () => {
  it('a task stored by an older release has no project', () => {
    const old = { ...task() } as Partial<Task>;
    delete old.projectId;
    expect(taskEntity.normalise(old as Task).projectId).toBeNull();
    const linked = task({ projectId: 'p' });
    expect(taskEntity.normalise(linked)).toBe(linked);
  });

  it('only the owner links a task', () => {
    const link = (source: 'owner' | 'ai') => ({
      id: 'c', entity: 'task' as const, row_id: 't', edited_at: at(15, 9), source, fields: { project_id: 'p' },
    });
    expect(taskEntity.mayApply?.(task(), 'project_id', link('ai'), {})).toBe(false);
    expect(taskEntity.mayApply?.(task(), 'project_id', link('owner'), {})).toBe(true);
  });
});

describe('research suggestion (S-28)', () => {
  const change = (source: 'owner' | 'ai', fields: Record<string, unknown>) => ({
    id: 'c', entity: 'task' as const, row_id: 't', edited_at: at(15, 9), source, fields,
  });

  it("the hint is the AI's; the owner may only clear it (as Undo does)", () => {
    expect(taskEntity.mayApply?.(task(), 'research_hint', change('ai', { research_hint: 'nearby' }), { research_hint: 'nearby' })).toBe(true);
    expect(taskEntity.mayApply?.(task(), 'research_hint', change('owner', { research_hint: 'topic' }), { research_hint: 'topic' })).toBe(false);
    expect(taskEntity.mayApply?.(task(), 'research_hint', change('owner', { research_hint: null }), { research_hint: null })).toBe(true);
  });

  it("the dismissal is the owner's alone", () => {
    const fields = { research_dismissed_at: at(15, 9) };
    expect(taskEntity.mayApply?.(task(), 'research_dismissed_at', change('ai', fields), fields)).toBe(false);
    expect(taskEntity.mayApply?.(task(), 'research_dismissed_at', change('owner', fields), fields)).toBe(true);
  });

  it('is read from the server, an unknown kind as none, and older device rows have none', () => {
    const base = { id: 't', title: 'T', raw_input: 'T', due_date: null, due_time: null, completed_at: null, deleted_at: null, captured_at: at(15, 9), field_edited_at: {} };
    expect(taskFromRow({ ...base, research_hint: 'products' }).researchHint).toBe('products');
    expect(taskFromRow({ ...base, research_hint: 'shopping' }).researchHint).toBeNull();
    const old = { ...task() } as Partial<Task>;
    delete old.researchHint;
    delete old.researchDismissedAt;
    expect(taskEntity.normalise(old as Task)).toMatchObject({ researchHint: null, researchDismissedAt: null });
  });
});

describe('notes (S-15)', () => {
  const change = (taskId: string, editedAt: string, fields: Change['fields'], source: Source = 'owner'): Change => ({
    id: `c-${editedAt}-${source}`, entity: 'task', row_id: taskId, edited_at: editedAt, source, fields,
  });

  it('are read from the server, odd values as none, and older device rows have none', () => {
    const base = { id: 't', title: 'T', raw_input: 'T', due_date: null, due_time: null, completed_at: null, deleted_at: null, captured_at: at(15, 9), field_edited_at: {} };
    expect(taskFromRow({ ...base, notes: 'See https://a.pl' }).notes).toBe('See https://a.pl');
    expect(taskFromRow({ ...base, notes: null }).notes).toBe('');
    expect(taskFromRow(base).notes).toBe('');
    const old = { ...task() } as Partial<Task>;
    delete old.notes;
    expect(taskEntity.normalise(old as Task).notes).toBe('');
    const t = task({ notes: 'kept' });
    expect(taskEntity.normalise(t)).toBe(t);
  });

  it('merge as one field: the later edit wins', () => {
    const t = task({ notes: 'old', fieldEditedAt: { notes: at(14, 10) }, fieldSource: { notes: 'owner' } });
    expect(applyChanges([t], [change(t.id, at(14, 11), { notes: 'new' })])[0].notes).toBe('new');
    expect(applyChanges([t], [change(t.id, at(14, 9), { notes: 'stale' })])[0].notes).toBe('old');
  });
});

describe('completion estimate (S-26)', () => {
  it('is read cleaned from the server, and older device rows have none', () => {
    const base = { id: 't', title: 'T', raw_input: 'T', due_date: null, due_time: null, completed_at: null, deleted_at: null, captured_at: at(15, 9), field_edited_at: {} };
    expect(taskFromRow({ ...base, completed_estimate_minutes: 45, completed_estimate_source: 'learned' })).toMatchObject({
      completedEstimateMinutes: 45,
      completedEstimateSource: 'learned',
    });
    expect(taskFromRow({ ...base, completed_estimate_source: 'guess' })).toMatchObject({
      completedEstimateMinutes: null,
      completedEstimateSource: null,
    });
    const old = { ...task() } as Partial<Task>;
    delete old.completedEstimateMinutes;
    delete old.completedEstimateSource;
    expect(taskEntity.normalise(old as Task)).toMatchObject({ completedEstimateMinutes: null, completedEstimateSource: null });
    const stored = task({ completedEstimateMinutes: 30, completedEstimateSource: 'default' });
    expect(taskEntity.normalise(stored)).toBe(stored);
  });

  it('only the owner\'s device sets it', () => {
    const snap = (source: 'owner' | 'ai') => ({
      id: 'c', entity: 'task' as const, row_id: 't', edited_at: at(15, 9), source,
      fields: { completed_estimate_minutes: 45, completed_estimate_source: 'owner' },
    });
    for (const field of ['completed_estimate_minutes', 'completed_estimate_source']) {
      expect(taskEntity.mayApply?.(task(), field, snap('ai'), {})).toBe(false);
      expect(taskEntity.mayApply?.(task(), field, snap('owner'), {})).toBe(true);
    }
  });
});

describe('formatDuration', () => {
  it('reads as minutes and hours', () => {
    expect([15, 60, 90, 125].map(formatDuration)).toEqual(['15 min', '1 h', '1 h 30 min', '2 h 5 min']);
  });
});

describe('task retention on the device', () => {
  it('keeps open tasks and those completed or deleted in the last 7 days', () => {
    const keep = (over: Partial<Task>) => taskEntity.keep(task(over), NOW);
    expect(keep({})).toBe(true);
    expect(keep({ completedAt: at(8, 12) })).toBe(true); // exactly 6 days ago
    expect(keep({ completedAt: at(6, 11) })).toBe(false);
    expect(keep({ deletedAt: at(10) })).toBe(true);
    expect(keep({ deletedAt: at(1) })).toBe(false);
  });

  it('keeps completed tasks with logged time for a year, as history only (S-19)', () => {
    const keep = (over: Partial<Task>) => taskEntity.keep(task(over), NOW);
    expect(keep({ completedAt: at(1, 10, 0, 6), hasTime: true })).toBe(true);
    expect(keep({ completedAt: at(1, 10, 0, 6) })).toBe(false);
    expect(keep({ completedAt: '2025-12-01T10:00:00Z', hasTime: true })).toBe(false);
    expect(keep({ completedAt: at(1, 10, 0, 6), deletedAt: at(2, 10, 0, 6), hasTime: true })).toBe(false);
    // Screens still see only the last week.
    expect(isCurrentTask(task({ completedAt: at(1, 10, 0, 6), hasTime: true }), NOW)).toBe(false);
    expect(isCurrentTask(task({ completedAt: at(10) }), NOW)).toBe(true);
    const [, completed] = taskEntity.fullFetchFilters(NOW);
    expect(completed).toMatch(/^completed_at\.is\.null,completed_at\.gte\.[^,]+,and\(has_time\.is\.true,completed_at\.gte\.2025-12-14/);
  });
});

describe('taskFromRow and localDay', () => {
  it('trims Postgres seconds from the time', () => {
    expect(
      taskFromRow({
        id: 'x',
        title: 'x',
        raw_input: 'x',
        due_date: '2026-12-15',
        due_time: '15:00:00',
        important: true,
        urgent: null,
        start_date: '2026-12-16',
        start_time: '09:30:00',
        duration_minutes: 45,
        completed_at: null,
        deleted_at: null,
        captured_at: at(14),
        field_edited_at: null,
      }),
    ).toMatchObject({
      dueTime: '15:00',
      important: true,
      urgent: null,
      startDate: '2026-12-16',
      startTime: '09:30',
      durationMinutes: 45,
      fieldEditedAt: {},
      fieldSource: {},
    });
  });

  it('formats the local day', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('formatDue', () => {
  it('labels nearby days, other days and years, with the time', () => {
    expect(formatDue(task({ dueDate: '2026-12-14', dueTime: '15:00' }), NOW)).toEqual({ label: 'Today 15:00', overdue: false });
    expect(formatDue(task({ dueDate: '2026-12-15' }), NOW)?.label).toBe('Tomorrow');
    expect(formatDue(task({ dueDate: '2026-12-19' }), NOW)?.label).toBe('Sat 19 Dec');
    expect(formatDue(task({ dueDate: '2027-01-05' }), NOW)?.label).toBe('Tue 5 Jan 2027');
    expect(formatDue(task(), NOW)).toBeNull();
  });

  it('marks open past-due tasks overdue, not completed ones', () => {
    expect(formatDue(task({ dueDate: '2026-12-13' }), NOW)).toEqual({ label: 'Yesterday', overdue: true });
    expect(formatDue(task({ dueDate: '2026-12-10', completedAt: at(14) }), NOW)?.overdue).toBe(false);
  });
});
