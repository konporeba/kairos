import { emptyRows } from '@/lib/entities';
import { overlay, type Change } from '@/lib/sync-model';
import { weekPlanEntity, weekPlanOf } from '@/lib/week-plans';

const OWNER = 'a0000000-0000-4000-8000-000000000001';
const T1 = 'd1000000-0000-4000-8000-000000000001';
const T2 = 'd1000000-0000-4000-8000-000000000002';

const change = (fields: Record<string, unknown>, at = '2026-12-23T18:00:00.000Z'): Change => ({
  id: `week_plan-${at}`,
  entity: 'week_plan',
  row_id: OWNER,
  edited_at: at,
  source: 'owner',
  fields,
});

describe('week plans', () => {
  it('reads a server row, cleaning ids to sets and the day to YYYY-MM-DD', () => {
    const row = weekPlanEntity.fromRow({
      id: OWNER,
      first_day: '2026-12-24',
      approved_at: '2026-12-23T18:00:00+00:00',
      task_ids: [T2, 'nope', T1, T2],
      left_out: null,
      field_edited_at: null,
      field_source: null,
    });
    expect(row).toEqual({
      id: OWNER,
      firstDay: '2026-12-24',
      approvedAt: '2026-12-23T18:00:00+00:00',
      taskIds: [T2, T1],
      leftOut: [],
      fieldEditedAt: {},
      fieldSource: {},
    });
    expect(weekPlanEntity.fromRow({ id: OWNER, first_day: 'soon' }).firstDay).toBeNull();
  });

  it('creates the row from the first change and merges later ones per field', () => {
    const [plan] = overlay(weekPlanEntity, [], [
      change({ first_day: '2026-12-24', approved_at: '2026-12-23T18:00:00.000Z', task_ids: [T1, T1, T2], left_out: [T2] }),
      change({ left_out: [] }, '2026-12-23T19:00:00.000Z'),
      change({ task_ids: [] }, '2026-12-23T17:00:00.000Z'), // older: ignored
    ]);
    expect(plan).toMatchObject({ id: OWNER, firstDay: '2026-12-24', taskIds: [T1, T2], leftOut: [], pending: true });
  });

  it('weekPlanOf gives the single row or null', () => {
    expect(weekPlanOf([])).toBeNull();
    const row = weekPlanEntity.fromRow({ id: OWNER });
    expect(weekPlanOf([row])).toBe(row);
  });

  it('starts empty in stored rows and keeps every row', () => {
    expect(emptyRows().week_plan).toEqual([]);
    expect(weekPlanEntity.keep(weekPlanEntity.fromRow({ id: OWNER }), new Date())).toBe(true);
    expect(weekPlanEntity.fullFetchFilters(new Date())).toEqual([]);
  });
});
