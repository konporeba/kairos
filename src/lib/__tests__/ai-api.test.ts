// Research calls (S-28) against a fake Supabase client: what each call sends, how errors are
// worded for the owner, and how stored results are read (bad links dropped, counts capped).
import {
  chooseResearchOption,
  isWebUrl,
  researchResultOf,
  researchRuns,
  ResearchStartError,
  runResearch,
  startResearch,
} from '@/lib/ai-api';

type Reply = { data: unknown; error: { code?: string; message: string } | null };

const mockCalls: unknown[][] = [];
const mockReplies: (Reply | Error)[] = [];

function mockNext(): Promise<Reply> {
  const next = mockReplies.shift() ?? { data: null, error: null };
  return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
}

jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      mockCalls.push(['rpc', name, args]);
      return mockNext();
    },
    from: (table: string) => {
      const calls: unknown[] = ['from', table];
      mockCalls.push(calls);
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order']) {
        builder[method] = (...args: unknown[]) => {
          calls.push([method, ...args]);
          return builder;
        };
      }
      builder.then = (resolve: (r: Reply) => unknown, reject: (e: unknown) => unknown) => mockNext().then(resolve, reject);
      return builder;
    },
    functions: {
      invoke: (name: string, options: unknown) => {
        mockCalls.push(['invoke', name, options]);
        return mockNext();
      },
    },
  },
}));

beforeEach(() => {
  mockCalls.length = 0;
  mockReplies.length = 0;
});

describe('startResearch', () => {
  it('sends the task, kind and trimmed hint, and resolves with the run id', async () => {
    mockReplies.push({ data: 'run-1', error: null });
    await expect(startResearch('t1', 'nearby', '  gas fitter ')).resolves.toBe('run-1');
    expect(mockCalls).toEqual([['rpc', 'start_research', { p_task: 't1', p_kind: 'nearby', p_query: 'gas fitter' }]]);
  });

  it('sends no hint when it is blank', async () => {
    mockReplies.push({ data: 'run-1', error: null });
    await startResearch('t1', 'topic', '   ');
    expect(mockCalls[0][2]).toMatchObject({ p_query: null });
  });

  it("shows the server's message for the rules it checks", async () => {
    mockReplies.push({ data: null, error: { code: '54000', message: "Today's 20 research runs are used up. Research again tomorrow." } });
    await expect(startResearch('t1', 'products')).rejects.toThrow("Today's 20 research runs are used up. Research again tomorrow.");
    mockReplies.push({ data: null, error: { code: '22023', message: 'Set your home area in Account to research nearby places.' } });
    await expect(startResearch('t1', 'nearby')).rejects.toBeInstanceOf(ResearchStartError);
  });

  it('words other failures generically', async () => {
    mockReplies.push({ data: null, error: { code: 'P0002', message: 'no such task' } });
    await expect(startResearch('t1', 'topic')).rejects.toThrow("Couldn't start research. Try again.");
    mockReplies.push(new Error('network down'));
    await expect(startResearch('t1', 'topic')).rejects.toThrow(/connection/);
  });
});

describe('runResearch', () => {
  it('invokes task-research with the run id and a long timeout', async () => {
    mockReplies.push({ data: { ok: true }, error: null });
    await runResearch('run-1');
    expect(mockCalls).toEqual([['invoke', 'task-research', { body: { runId: 'run-1' }, timeout: 150_000 }]]);
  });

  it('swallows every failure: the sweep catches up', async () => {
    mockReplies.push(new Error('offline'));
    await expect(runResearch('run-1')).resolves.toBeUndefined();
    mockReplies.push({ data: null, error: { message: 'FunctionsHttpError' } });
    await expect(runResearch('run-1')).resolves.toBeUndefined();
  });
});

describe('researchRuns', () => {
  it("reads the task's runs newest first", async () => {
    mockReplies.push({
      data: [
        {
          id: 'r2', task_id: 't1', kind: 'topic', query: null, status: 'done', error: null, model: 'claude-opus-5-5',
          result: { summary: 's', writeUp: 'Descale monthly.', sources: [{ title: 'Guide', url: 'https://example.com/g' }] },
          created_at: '2027-01-11T10:00:00Z', finished_at: '2027-01-11T10:01:00Z', chosen_index: null,
        },
        { id: 'r1', task_id: 't1', kind: 'nearby', query: 'x', status: 'failed', error: 'boom', model: null, result: null, created_at: '2027-01-10T10:00:00Z', finished_at: '2027-01-10T10:03:00Z', chosen_index: null },
        { id: 'r0', task_id: 't1', kind: 'flights', status: 'done', result: {} },
      ],
      error: null,
    });
    const runs = await researchRuns('t1');
    expect(mockCalls[0]).toEqual([
      'from', 'research_runs',
      ['select', 'id, task_id, kind, query, status, error, result, model, created_at, finished_at, chosen_index'],
      ['eq', 'task_id', 't1'],
      ['order', 'created_at', { ascending: false }],
    ]);
    expect(runs?.map((r) => r.id)).toEqual(['r2', 'r1']);
    expect(runs?.[0].result).toEqual({ kind: 'topic', summary: 's', writeUp: 'Descale monthly.', sources: [{ title: 'Guide', url: 'https://example.com/g' }] });
    expect(runs?.[1]).toMatchObject({ status: 'failed', error: 'boom', result: null, chosenIndex: null });
  });

  it('is null when they could not be read', async () => {
    mockReplies.push({ data: null, error: { message: 'offline' } });
    expect(await researchRuns('t1')).toBeNull();
    mockReplies.push(new Error('offline'));
    expect(await researchRuns('t1')).toBeNull();
  });
});

describe('chooseResearchOption', () => {
  it('sends the pick, or null to unpick', async () => {
    await chooseResearchOption('r1', 2);
    await chooseResearchOption('r1', null);
    expect(mockCalls).toEqual([
      ['rpc', 'choose_research_option', { p_run: 'r1', p_index: 2 }],
      ['rpc', 'choose_research_option', { p_run: 'r1', p_index: null }],
    ]);
  });

  it('throws when the pick was not saved', async () => {
    mockReplies.push({ data: null, error: { message: 'no option 7' } });
    await expect(chooseResearchOption('r1', 7)).rejects.toThrow('no option 7');
  });
});

describe('researchResultOf', () => {
  const place = (name: string, url: string) => ({ name, url, reason: 'Well reviewed', rating: 4.8, reviews: 120, distanceKm: 3.2 });

  it('drops places without an http(s) link and keeps at most 3, each with its stored position', () => {
    const result = researchResultOf('nearby', {
      summary: 'Gas fitters near Podgórze',
      shortfall: 'Only 3 well-reviewed services within 25 km',
      options: [place('A', 'javascript:alert(1)'), place('B', 'https://b.pl'), 'junk', place('C', 'http://c.pl'), place('D', 'https://d.pl'), place('E', 'https://e.pl')],
    });
    expect(result).toMatchObject({ kind: 'nearby', shortfall: 'Only 3 well-reviewed services within 25 km' });
    expect(result?.kind === 'nearby' && result.options.map((o) => [o.name, o.index])).toEqual([['B', 1], ['C', 3], ['D', 4]]);
  });

  it('keeps products with a price, shop and link, at most 5, and up to 2 valid other shops', () => {
    const product = (name: string) => ({
      name, price: 199.99, currency: 'PLN', shop: 'Shop', url: 'https://shop.pl/p', reason: 'Best value',
      otherShops: [{ shop: 'X', price: 210, url: 'ftp://x' }, { shop: 'Y', price: 205, url: 'https://y.pl' }, { shop: 'Z', price: 220, url: 'https://z.pl' }, { shop: 'W', price: 230, url: 'https://w.pl' }],
    });
    const result = researchResultOf('products', {
      summary: 's',
      options: [product('1'), { ...product('no price'), price: 'cheap' }, product('2'), product('3'), product('4'), product('5'), product('6')],
    });
    expect(result?.kind === 'products' && result.options.map((o) => o.name)).toEqual(['1', '2', '3', '4', '5']);
    expect(result?.kind === 'products' && result.options[0].otherShops).toEqual([
      { shop: 'Y', price: 205, url: 'https://y.pl' },
      { shop: 'Z', price: 220, url: 'https://z.pl' },
    ]);
  });

  it('keeps a topic write-up with its linked sources only', () => {
    expect(
      researchResultOf('topic', { summary: 's', writeUp: 'Use citric acid.', sources: [{ title: 'A', url: 'https://a.pl' }, { title: 'B', url: 'data:x' }, { url: 'https://c.pl' }] }),
    ).toEqual({ kind: 'topic', summary: 's', writeUp: 'Use citric acid.', sources: [{ title: 'A', url: 'https://a.pl' }, { title: 'https://c.pl', url: 'https://c.pl' }] });
  });

  it('is null when it is not a result of that kind', () => {
    expect(researchResultOf('topic', { summary: 's' })).toBeNull();
    expect(researchResultOf('nearby', { summary: 's' })).toBeNull();
    expect(researchResultOf('products', null)).toBeNull();
  });

  it('shows only http(s) links', () => {
    expect(isWebUrl('https://a.pl')).toBe(true);
    expect(isWebUrl('http://a.pl/x?y')).toBe(true);
    expect(isWebUrl('javascript:alert(1)')).toBe(false);
    expect(isWebUrl('a.pl')).toBe(false);
    expect(isWebUrl(undefined)).toBe(false);
  });
});
