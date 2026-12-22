import { olderHitOf, searchOlderCompleted } from '@/lib/search-api';

type Reply = { data: unknown; error: unknown };
const mockReplies: (Reply | Error)[] = [];
const mockCalls: { fn: string; args: unknown }[] = [];

jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (fn: string, args: unknown) => {
      mockCalls.push({ fn, args });
      return {
        abortSignal: () => {
          const reply = mockReplies.shift() ?? { data: [], error: null };
          return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
        },
      };
    },
  },
}));

const ROW = {
  id: 'c1',
  title: 'Faktura dla X',
  completed_at: '2026-12-01T10:00:00+00:00',
  parent_title: 'Rozliczenia',
  list_name: 'Praca',
  tag_names: ['klient', 7, ''],
};

beforeEach(() => {
  mockReplies.length = 0;
  mockCalls.length = 0;
});

describe('olderHitOf', () => {
  it('reads a row, dropping odd tag names', () => {
    expect(olderHitOf(ROW)).toEqual({
      id: 'c1',
      title: 'Faktura dla X',
      completedAt: '2026-12-01T10:00:00+00:00',
      parentTitle: 'Rozliczenia',
      listName: 'Praca',
      tagNames: ['klient'],
    });
  });

  it('defaults missing extras and skips rows without id, title or a valid completion', () => {
    expect(olderHitOf({ id: 'c2', title: 'x', completed_at: '2026-12-01T10:00:00Z' })).toMatchObject({
      parentTitle: null,
      listName: null,
      tagNames: [],
    });
    expect(olderHitOf({ title: 'x', completed_at: '2026-12-01T10:00:00Z' })).toBeNull();
    expect(olderHitOf({ id: 'c3', completed_at: '2026-12-01T10:00:00Z' })).toBeNull();
    expect(olderHitOf({ id: 'c4', title: 'x', completed_at: 'soon' })).toBeNull();
    expect(olderHitOf(null)).toBeNull();
  });
});

describe('searchOlderCompleted', () => {
  it('calls the RPC with the query and the cap, skipping malformed rows', async () => {
    mockReplies.push({ data: [ROW, { id: 'bad' }], error: null });
    const hits = await searchOlderCompleted('faktura');
    expect(mockCalls).toEqual([{ fn: 'search_completed_tasks', args: { p_query: 'faktura', p_limit: 50 } }]);
    expect(hits?.map((h) => h.id)).toEqual(['c1']);
  });

  it('answers null on an error, a thrown failure or a non-array reply', async () => {
    mockReplies.push({ data: null, error: { message: 'offline' } });
    expect(await searchOlderCompleted('faktura')).toBeNull();
    mockReplies.push(new Error('network'));
    expect(await searchOlderCompleted('faktura')).toBeNull();
    mockReplies.push({ data: { nope: true }, error: null });
    expect(await searchOlderCompleted('faktura')).toBeNull();
  });

  it('answers null without calling when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await searchOlderCompleted('faktura', controller.signal)).toBeNull();
    expect(mockCalls).toHaveLength(0);
  });
});
