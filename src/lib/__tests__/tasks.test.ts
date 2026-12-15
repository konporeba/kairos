import type { Change, Source } from '@/lib/sync-model';
import { applyChanges, formatDue, listTasks, localDay, type Task, taskEntity, taskFromRow, todayTasks } from '@/lib/tasks';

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
    priority: 0,
    completedAt: null,
    deletedAt: null,
    capturedAt: at(14, 9),
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

const ids = (tasks: Task[]) => tasks.map((t) => t.title);

describe('todayTasks', () => {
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

  it('orders overdue first, then timed before untimed, then priority, then capture order; completed today last', () => {
    const tasks = [
      task({ title: 'done today', dueDate: '2026-12-14', completedAt: at(14, 11), priority: 3 }),
      task({ title: 'untimed low', dueDate: '2026-12-14', priority: 1, capturedAt: at(14, 8) }),
      task({ title: 'untimed high', dueDate: '2026-12-14', priority: 3, capturedAt: at(14, 9) }),
      task({ title: 'undated high later', priority: 3, capturedAt: at(14, 10) }),
      task({ title: 'timed 15:00', dueDate: '2026-12-14', dueTime: '15:00' }),
      task({ title: 'timed 09:00', dueDate: '2026-12-14', dueTime: '09:00' }),
      task({ title: 'overdue newer', dueDate: '2026-12-12' }),
      task({ title: 'overdue older', dueDate: '2026-12-01' }),
    ];
    expect(ids(todayTasks(tasks, NOW))).toEqual([
      'overdue older',
      'overdue newer',
      'timed 09:00',
      'timed 15:00',
      'untimed high',
      'undated high later',
      'untimed low',
      'done today',
    ]);
  });

  it('drops deleted tasks and tasks completed before today', () => {
    const deleted = task({ deletedAt: at(14, 11) });
    const doneYesterday = task({ dueDate: '2026-12-13', completedAt: at(13, 18) });
    expect(todayTasks([deleted, doneYesterday], NOW)).toEqual([]);
  });
});

describe('listTasks', () => {
  it('orders open tasks by due date (undated last), priority, newest capture', () => {
    const tasks = [
      task({ title: 'undated old', capturedAt: at(1) }),
      task({ title: 'undated new', capturedAt: at(13) }),
      task({ title: 'later', dueDate: '2026-12-20' }),
      task({ title: 'soon low', dueDate: '2026-12-15', priority: 1 }),
      task({ title: 'soon high', dueDate: '2026-12-15', priority: 3 }),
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
      change('new', at(14, 10), { title: 'buy milk', raw_input: 'buy milk', captured_at: at(14, 10), priority: 0 }),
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
      priority: 1,
      fieldEditedAt: { due_date: at(14, 9), priority: at(14, 9) },
      fieldSource: { due_date: 'ai', priority: 'ai' },
    });
    const [result] = applyChanges([a], [
      change(a.id, at(14, 10), { due_date: '2026-12-16' }, 'ai'),
      change(a.id, at(14, 11), { priority: 3 }, 'owner'),
    ]);
    expect(result).toMatchObject({ dueDate: '2026-12-16', priority: 3, fieldSource: { due_date: 'ai', priority: 'owner' } });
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
        priority: 3,
        completed_at: null,
        deleted_at: null,
        captured_at: at(14),
        field_edited_at: null,
      }),
    ).toMatchObject({ dueTime: '15:00', priority: 3, fieldEditedAt: {}, fieldSource: {} });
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
