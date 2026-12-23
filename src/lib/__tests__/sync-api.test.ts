// The server side of sync against a fake Supabase client: which query each fetch builds,
// how it pages, and how apply_changes' reply is read.
import { afterUpdated, CURSOR_OVERLAP_MS, supabaseSyncApi } from '@/lib/sync-api';

type Call = [method: string, ...args: unknown[]];
type Reply = { data: unknown; error: { message: string } | null; status: number };

const mockQueries: Call[][] = [];
const mockReplies: Reply[] = [];

function mockBuilder(calls: Call[]) {
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'or', 'order', 'gte', 'gt', 'limit', 'abortSignal']) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  builder.then = (resolve: (r: Reply) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(mockReplies.shift() ?? { data: [], error: null, status: 200 }).then(resolve, reject);
  return builder;
}

jest.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const calls: Call[] = [['from', table]];
      mockQueries.push(calls);
      return mockBuilder(calls);
    },
    rpc: (name: string, args: unknown) => {
      const calls: Call[] = [['rpc', name, args]];
      mockQueries.push(calls);
      return mockBuilder(calls);
    },
  },
}));

const row = (id: string, updatedAt: string) => ({
  id,
  title: id,
  raw_input: id,
  due_date: null,
  due_time: null,
  important: null,
  urgent: null,
  start_date: null,
  start_time: null,
  duration_minutes: null,
  completed_at: null,
  deleted_at: null,
  captured_at: '2026-12-14T09:00:00Z',
  field_edited_at: { title: '2026-12-14T09:00:00Z' },
  field_source: { title: 'owner' },
  updated_at: updatedAt,
});

const NOW = new Date('2026-12-15T12:00:00Z');

beforeEach(() => {
  mockQueries.length = 0;
  mockReplies.length = 0;
});

describe('fetchRows', () => {
  it('without a cursor fetches the full window in id order', async () => {
    mockReplies.push({ data: [row('a', '2026-12-15T10:00:00Z'), row('b', '2026-12-15T11:00:00Z')], error: null, status: 200 });
    const result = await supabaseSyncApi.fetchRows('task', null, NOW);

    expect(result).toEqual({
      ok: true,
      data: { rows: [expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'b' })], newest: '2026-12-15T11:00:00Z' },
    });
    const calls = mockQueries[0];
    expect(calls[0]).toEqual(['from', 'tasks']);
    expect(calls.filter(([m]) => m === 'or')).toHaveLength(2);
    expect(calls).toContainEqual(['order', 'id']);
    expect(calls).toContainEqual(['limit', 500]);
    expect(calls.some(([m]) => m === 'gte' || m === 'gt')).toBe(false);
  });

  it('without a cursor continues each page after the last id read, not by offset', async () => {
    const page = Array.from({ length: 500 }, (_, i) => row(`r${String(i).padStart(3, '0')}`, '2026-12-15T10:00:00Z'));
    mockReplies.push({ data: page, error: null, status: 200 }, { data: [row('zz', '2026-12-15T10:00:00Z')], error: null, status: 200 });
    const result = await supabaseSyncApi.fetchRows('task', null, NOW);

    expect(result.ok && result.data.rows).toHaveLength(501);
    const [first, second] = mockQueries;
    expect(first.some(([m]) => m === 'gt')).toBe(false);
    expect(second).toContainEqual(['gt', 'id', 'r499']);
    expect(second.filter(([m]) => m === 'or')).toHaveLength(2); // the window filters stay
  });

  it('with a cursor re-reads 5 minutes before it, by updated_at, and pages to the end', async () => {
    const page = Array.from({ length: 500 }, (_, i) => row(`r${i}`, '2026-12-15T10:00:00Z'));
    mockReplies.push({ data: page, error: null, status: 200 }, { data: [row('last', '2026-12-15T11:30:00Z')], error: null, status: 200 });
    const since = '2026-12-15T10:00:00.000Z';
    const result = await supabaseSyncApi.fetchRows('task', since, NOW);

    expect(result.ok && result.data.rows).toHaveLength(501);
    expect(result.ok && result.data.newest).toBe('2026-12-15T11:30:00Z');
    const [first, second] = mockQueries;
    expect(first).toContainEqual(['gte', 'updated_at', new Date(Date.parse(since) - CURSOR_OVERLAP_MS).toISOString()]);
    expect(first).toContainEqual(['order', 'updated_at']);
    expect(first).toContainEqual(['order', 'id']);
    expect(first.some(([m]) => m === 'or')).toBe(false);
    // The next page starts after the last row read, in (updated_at, id) order.
    expect(second).toContainEqual(['or', afterUpdated(page[499])]);
    expect(second).toContainEqual(['gte', 'updated_at', new Date(Date.parse(since) - CURSOR_OVERLAP_MS).toISOString()]);
  });

  it('builds the (updated_at, id) keyset filter with quoted values', () => {
    expect(afterUpdated(row('b-1', '2026-12-15T10:00:00.123456+00:00'))).toBe(
      'updated_at.gt."2026-12-15T10:00:00.123456+00:00",and(updated_at.eq."2026-12-15T10:00:00.123456+00:00",id.gt."b-1")',
    );
  });

  it('reports a failed page as an error with its status', async () => {
    mockReplies.push({ data: null, error: { message: 'Payment Required' }, status: 402 });
    expect(await supabaseSyncApi.fetchRows('task', null, NOW)).toEqual({
      ok: false,
      network: false,
      status: 402,
      message: 'Payment Required',
    });
  });
});

describe('applyChanges', () => {
  it('calls apply_changes and reads the rows per entity', async () => {
    mockReplies.push({ data: { task: [row('a', '2026-12-15T10:00:00Z')] }, error: null, status: 200 });
    const change = { id: 'c', entity: 'task' as const, row_id: 'a', edited_at: '2026-12-15T10:00:00Z', source: 'owner' as const, fields: { title: 'a' } };
    const result = await supabaseSyncApi.applyChanges([change]);

    expect(mockQueries[0][0]).toEqual(['rpc', 'apply_changes', { changes: [change] }]);
    expect(result).toEqual({
      ok: true,
      data: { folder: [], list: [], tag: [], goal: [], project: [], ai_change: [], setting: [], meeting: [], day_plan: [], postponement: [], week_plan: [], meeting_note: [], time_entry: [], plan_day: [], ready_by_share: [], report_takeaway: [], weekly_review: [], task_attachment: [], habit: [], habit_checkin: [], task: [expect.objectContaining({ id: 'a', fieldSource: { title: 'owner' } })] },
    });
  });
});
