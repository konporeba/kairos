import { type AiChange, aiChangeEntity, canUndo, describeValue, fieldLabel, isRollover, recentApplied } from '@/lib/ai-changes';
import type { Task } from '@/lib/tasks';

const change = (over: Partial<AiChange>): AiChange => ({
  id: 'c1',
  rowId: 't1',
  field: 'due_date',
  before: '2026-12-18',
  after: '2026-12-19',
  confidence: null,
  model: 'rollover',
  kind: 'applied',
  status: 'active',
  batchId: null,
  createdAt: '2026-12-18T23:05:00Z',
  fieldEditedAt: {},
  fieldSource: {},
  ...over,
});

const task = { id: 't1', dueDate: '2026-12-19', listId: 'L1' } as unknown as Task;

describe('roll-over entries in the AI log (S-06)', () => {
  it('are recognised by their model', () => {
    expect(isRollover(change({}))).toBe(true);
    expect(isRollover(change({ model: 'jev-1.14.0', field: 'list_id' }))).toBe(false);
  });

  it('can never be undone (a past due date never comes back)', () => {
    expect(canUndo(change({}), task)).toBe(false);
    expect(canUndo(change({ model: 'jev-1.14.0', field: 'list_id', before: null, after: 'L1' }), task)).toBe(true);
  });

  it('are left out of the AI activity list', () => {
    const sort = change({ id: 'c2', model: 'jev-1.14.0', field: 'list_id', after: 'L1' });
    expect(recentApplied([change({}), sort])).toEqual([[sort]]);
  });

  it('are kept on the device for 30 days only, unlike other active entries', () => {
    const now = new Date('2027-02-01T12:00:00Z');
    expect(aiChangeEntity.keep(change({}), now)).toBe(false);
    expect(aiChangeEntity.keep(change({ createdAt: '2027-01-20T23:05:00Z' }), now)).toBe(true);
    expect(aiChangeEntity.keep(change({ model: 'jev-1.14.0', field: 'list_id' }), now)).toBe(true);
    expect(aiChangeEntity.fullFetchFilters(now)).toEqual([
      'and(status.eq.active,or(model.is.null,model.neq.rollover)),created_at.gte.2027-01-02T12:00:00.000Z',
    ]);
  });

  it('read as a due date', () => {
    expect(fieldLabel('due_date')).toBe('Due date');
    expect(describeValue('due_date', '2026-12-21', [], [])).toBe('Mon 21 Dec');
    expect(describeValue('due_date', null, [], [])).toBe('No date');
  });
});
