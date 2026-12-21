import assert from 'node:assert/strict';
import Anthropic from 'npm:@anthropic-ai/sdk@1.20.0';

import { cleanText, handle, type HandleDeps, MAX_TEXT, readInput, type StoredTakeaway } from './write.ts';

const OWNER = '11111111-1111-4111-8111-111111111111';
const body = {
  range: 'week',
  sections: [
    { section: 'completion', inputs: { chosen: 'Week of 4 Jan', done: [9, 12] } },
    { section: 'postpones', inputs: { chosen: 'Week of 4 Jan', count: [2, 7], top: ['Report'] } },
  ],
};

function deps(reply: () => unknown) {
  const calls: { params: { model: string; messages: { content: string }[] }; options: unknown }[] = [];
  const stored: Parameters<HandleDeps['store']>[0][] = [];
  const client = {
    messages: {
      parse: async (params: (typeof calls)[number]['params'], options: unknown) => {
        calls.push({ params, options });
        return reply();
      },
    },
  } as unknown as Anthropic;
  const d: HandleDeps = {
    client: () => client,
    store: async (rows) => {
      stored.push(rows);
      return rows.map((r, i): StoredTakeaway => ({
        id: `id-${i}`, range: r.range, section: r.section, text: r.text, inputs: r.inputs, model: r.model,
        written_at: r.written_at, updated_at: r.written_at,
      }));
    },
    now: () => new Date('2027-01-06T10:00:00Z'),
  };
  return { deps: d, calls, stored };
}

const answer = (takeaways: { section: string; text: string }[]) => () => ({
  model: 'claude-haiku-5-5',
  stop_reason: 'end_turn',
  parsed_output: { takeaways },
});

Deno.test('refuses unusable requests', () => {
  const problem = (b: unknown) => 'problem' in readInput(b);
  assert.ok(problem(null));
  assert.ok(problem({ ...body, range: 'day' }), 'unknown range');
  assert.ok(problem({ range: 'week', sections: [] }), 'no sections');
  assert.ok(problem({ range: 'week', sections: [{ section: 'tags', inputs: {} }] }), 'unknown section');
  assert.ok(problem({ range: 'week', sections: [{ section: 'completion', inputs: {} }, { section: 'completion', inputs: {} }] }), 'repeated');
  assert.ok(problem({ range: 'week', sections: [{ section: 'completion', inputs: 3 }] }), 'inputs not an object');
  const six = ['completion', 'planned', 'postpones', 'estimates', 'breakdown', 'completion'].map((section) => ({ section, inputs: {} }));
  assert.ok(problem({ range: 'week', sections: six }), 'more than 5');
  assert.ok(problem({ range: 'week', sections: [{ section: 'breakdown', inputs: { names: 'x'.repeat(17 * 1024) } }] }), 'over 16 KB');
  assert.deepEqual(readInput(body), body);
});

Deno.test('a refused body is a 400 and reaches neither Claude nor the database', async () => {
  const { deps: d, calls, stored } = deps(answer([]));
  const res = await handle(d, OWNER, { range: 'week', sections: [{ section: 'tags', inputs: {} }] });
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
  assert.equal(stored.length, 0);
});

Deno.test('stores one line per section sent, with its inputs as received; extra sections are dropped', async () => {
  const { deps: d, calls, stored } = deps(
    answer([
      { section: 'completion', text: '  You finished 12 tasks,   3 more than the week before. ' },
      { section: 'postpones', text: 'Report slipped most: 3 of your 7 postpones.' },
      { section: 'estimates', text: 'Invented.' },
      { section: 'completion', text: 'A second line for the same section.' },
    ]),
  );
  const res = await handle(d, OWNER, body);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1, 'one call for every section');
  assert.equal(calls[0].params.model, 'claude-haiku-5-5');
  assert.deepEqual(calls[0].options, { timeout: 20_000 });
  assert.ok(calls[0].params.messages[0].content.includes('"Week of 4 Jan"'), 'the figures are sent');
  assert.deepEqual(stored, [
    [
      {
        section: 'completion', text: 'You finished 12 tasks, 3 more than the week before.', inputs: body.sections[0].inputs,
        model: 'claude-haiku-5-5', owner_id: OWNER, range: 'week', written_at: '2027-01-06T10:00:00.000Z',
      },
      {
        section: 'postpones', text: 'Report slipped most: 3 of your 7 postpones.', inputs: body.sections[1].inputs,
        model: 'claude-haiku-5-5', owner_id: OWNER, range: 'week', written_at: '2027-01-06T10:00:00.000Z',
      },
    ],
  ]);
  // Every stored row is the caller's: another owner's rows are never touched.
  assert.ok(stored.flat().every((r) => r.owner_id === OWNER));
  assert.deepEqual((res.body as { takeaways: StoredTakeaway[] }).takeaways.map((t) => t.section), ['completion', 'postpones']);
});

Deno.test('a provider failure, a refusal or no usable line is a 503 and stores nothing', async () => {
  const failures: (() => unknown)[] = [
    () => {
      throw new Anthropic.APIError(500, undefined, 'boom', new Headers());
    },
    () => ({ model: 'claude-haiku-5-5', stop_reason: 'refusal', parsed_output: null }),
    answer([{ section: 'completion', text: '   ' }]),
    answer([{ section: 'estimates', text: 'Not asked for.' }]),
  ];
  for (const reply of failures) {
    const { deps: d, stored } = deps(reply);
    const res = await handle(d, OWNER, body);
    assert.equal(res.status, 503);
    assert.ok(typeof (res.body as { error: string }).error === 'string');
    assert.equal(stored.length, 0);
  }
});

Deno.test('a missing key is a 503 too', async () => {
  const { deps: d, stored } = deps(answer([]));
  d.client = () => {
    throw new Error('no key');
  };
  const res = await handle(d, OWNER, body);
  assert.equal(res.status, 503);
  assert.equal(stored.length, 0);
});

Deno.test('cleans the text and keeps it within the stored limit', () => {
  assert.equal(cleanText('  a \n b  '), 'a b');
  assert.equal(cleanText('   '), null);
  const long = cleanText('x'.repeat(300)) as string;
  assert.equal(long.length, MAX_TEXT);
  assert.ok(long.endsWith('…'));
});
