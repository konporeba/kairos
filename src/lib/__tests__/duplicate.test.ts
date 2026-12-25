import { duplicateRows } from '@/lib/duplicate';
import type { Task } from '@/lib/tasks';

const base = {
  rawInput: 'x',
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
  reminders: [],
  repeatRule: null,
  repeatFrom: 'due',
  waitingFor: null,
  followUpOn: null,
  projectId: null,
  notes: '',
};
const task = (id: string, over: Partial<Task>): Task => ({ ...base, id, title: id, ...over }) as unknown as Task;

function ids() {
  let n = 0;
  return () => `new-${++n}`;
}

describe('duplicateRows', () => {
  it('copies what the task holds, with new checklist ids, and its open subtasks', () => {
    const original = task('t1', {
      title: 'Pay rent',
      dueDate: '2026-12-28',
      dueTime: '10:00',
      listId: 'l1',
      tagIds: ['g1'],
      important: true,
      reminders: [{ minutes: 15 }],
      repeatRule: 'DTSTART:20261228\nRRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28',
      checklist: [{ id: 'c1', text: 'Check amount', done: true }],
      notes: 'IBAN in the contract',
    });
    const rows = duplicateRows(original, [original, task('s1', { parentId: 't1' }), task('s2', { parentId: 't1', completedAt: '2026-12-20T10:00:00Z' })], ids());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      entity: 'task',
      id: 'new-1',
      fields: {
        title: 'Pay rent',
        raw_input: 'Pay rent',
        notes: 'IBAN in the contract',
        due_date: '2026-12-28',
        due_time: '10:00',
        list_id: 'l1',
        tag_ids: ['g1'],
        important: true,
        reminders: [{ minutes: 15 }],
        repeat_rule: 'DTSTART:20261228\nRRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=28',
        repeat_from: 'due',
        checklist: [{ id: 'new-2', text: 'Check amount', done: true }],
      },
    });
    expect(rows[1].fields).toEqual({ title: 's1', raw_input: 's1', parent_id: 'new-1' });
  });
});
