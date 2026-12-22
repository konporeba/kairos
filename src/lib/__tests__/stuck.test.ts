import { isStuck, type Postponement, stuckTaskIds } from '@/lib/postponements';
import { bookSlotFields, handOffFields, keepFields, slotDay } from '@/lib/stuck';

const T = 'task-1';
const p = (n: number, createdAt: string, taskId = T): Postponement => ({
  id: `p-${taskId}-${n}`,
  taskId,
  fromDate: '2026-12-14',
  toDate: '2026-12-15',
  kind: 'auto',
  reason: null,
  aiChangeId: null,
  rescheduledAt: null,
  createdAt,
  fieldEditedAt: {},
  fieldSource: {},
});

const three = [p(1, '2026-12-15T00:05:00Z'), p(2, '2026-12-16T00:05:00Z'), p(3, '2026-12-17T00:05:00Z')];
const task = (over: Partial<{ completedAt: string | null; deletedAt: string | null; waitingFor: string | null; stuckDecidedAt: string | null }> = {}) => ({
  id: T,
  completedAt: null,
  deletedAt: null,
  waitingFor: null,
  stuckDecidedAt: null,
  researchHint: null,
  researchDismissedAt: null,
  ...over,
});

describe('isStuck (S-21)', () => {
  it('prompts from the 3rd postponement, never before', () => {
    expect(isStuck(task(), three.slice(0, 2))).toBe(false);
    expect(isStuck(task(), three)).toBe(true);
  });

  it('stays quiet after a decision until the task is postponed again', () => {
    expect(isStuck(task({ stuckDecidedAt: '2026-12-17T09:00:00Z' }), three)).toBe(false);
    const fourth = [...three, p(4, '2026-12-18T00:05:00Z')];
    expect(isStuck(task({ stuckDecidedAt: '2026-12-17T09:00:00Z' }), fourth)).toBe(true);
  });

  it('a booking whose postponement the server stamped the decision past stays quiet', () => {
    // The booking's own postponement was created when the save synced; the server moved the
    // decision to that moment.
    const booked = [...three, p(4, '2026-12-17T10:00:00.123Z')];
    expect(isStuck(task({ stuckDecidedAt: '2026-12-17T10:00:00.123Z' }), booked)).toBe(false);
  });

  it('never prompts for a waiting, completed or deleted task', () => {
    expect(isStuck(task({ waitingFor: 'Anna' }), three)).toBe(false);
    expect(isStuck(task({ completedAt: '2026-12-17T09:00:00Z' }), three)).toBe(false);
    expect(isStuck(task({ deletedAt: '2026-12-17T09:00:00Z' }), three)).toBe(false);
  });

  it('stuckTaskIds lists only stuck tasks and caches per list', () => {
    const tasks = [task(), { ...task(), id: 'task-2' }];
    const ps = [...three, p(1, '2026-12-15T00:05:00Z', 'task-2')];
    const ids = stuckTaskIds(tasks, ps);
    expect([...ids]).toEqual([T]);
    expect(stuckTaskIds(tasks, ps)).toBe(ids);
  });
});

describe('decision fields (S-21)', () => {
  const now = new Date(2026, 11, 17, 9, 30);
  const today = '2026-12-17';

  it('keep as is stamps the decision only', () => {
    expect(keepFields(now)).toEqual({ stuck_decided_at: now.toISOString() });
  });

  it('hand off needs a name and stamps the decision', () => {
    expect(handOffFields('  ', '2026-12-20', now)).toBeNull();
    expect(handOffFields(' Anna ', '2026-12-20', now)).toEqual({
      waiting_for: 'Anna',
      follow_up_on: '2026-12-20',
      stuck_decided_at: now.toISOString(),
    });
  });

  it('book a slot moves an earlier due date to the slot day', () => {
    expect(bookSlotFields({ dueDate: today }, { day: '2026-12-19', time: '1000', minutes: 60 }, now, today)).toEqual({
      fields: { start_date: '2026-12-19', start_time: '10:00', duration_minutes: 60, due_date: '2026-12-19', stuck_decided_at: now.toISOString() },
    });
  });

  it('book a slot keeps a later due date, or none', () => {
    const later = bookSlotFields({ dueDate: '2026-12-24' }, { day: '2026-12-19', time: '10:00', minutes: null }, now, today);
    expect(later).toEqual({ fields: { start_date: '2026-12-19', start_time: '10:00', stuck_decided_at: now.toISOString() } });
    const none = bookSlotFields({ dueDate: null }, { day: '2026-12-19', time: '10:00', minutes: null }, now, today);
    expect('fields' in none && none.fields.due_date).toBeUndefined();
  });

  it('book a slot today only at a time still ahead', () => {
    expect(bookSlotFields({ dueDate: today }, { day: today, time: '09:00', minutes: null }, now, today)).toEqual({
      problem: 'That time has passed — pick a later one.',
    });
    const later = bookSlotFields({ dueDate: today }, { day: today, time: '14:00', minutes: null }, now, today);
    expect('fields' in later && later.fields.due_date).toBeUndefined();
  });

  it('book a slot refuses a past day or a non-time', () => {
    expect(bookSlotFields({ dueDate: today }, { day: '2026-12-16', time: '10:00', minutes: null }, now, today)).toEqual({
      problem: 'Pick a day from today on.',
    });
    expect('problem' in bookSlotFields({ dueDate: today }, { day: today, time: 'soon', minutes: null }, now, today)).toBe(true);
  });

  it('a typed slot day may be today', () => {
    expect(slotDay('today', now, today)).toEqual({ date: today });
    expect(slotDay('in 3 days', now, today)).toEqual({ date: '2026-12-20' });
  });
});
