import assert from 'node:assert/strict';
import type Anthropic from 'npm:@anthropic-ai/sdk@1.20.0';

import { CLAUDE_MODEL, createClaude, fence, matchDuplicate, tidyTask } from './claude.ts';
import { ProviderError } from './jev.ts';

type Params = { model: string; output_config?: unknown; messages: { content: string }[] };

function fakeClient(reply: (params: Params) => unknown): { client: Anthropic; calls: Params[] } {
  const calls: Params[] = [];
  const client = {
    messages: {
      parse: async (params: Params) => {
        calls.push(params);
        return reply(params);
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

const parsed = (title: string, keywords: string[], stop = 'end_turn', research: string | null = null) => ({
  model: CLAUDE_MODEL,
  stop_reason: stop,
  parsed_output: stop === 'refusal' ? null : { title, keywords, research },
});

Deno.test('returns the corrected title and keywords from the structured reply', async () => {
  const { client, calls } = fakeClient(() => parsed('Zadzwonić do Basi w sprawie faktury', ['faktura', 'basia']));
  const result = await tidyTask(client, { title: 'zadzwonic do basi w sprawie faktury', rawInput: 'zadzwonic do basi w sprawie faktury', fixTitle: true });
  assert.deepEqual(result, { model: CLAUDE_MODEL, title: 'Zadzwonić do Basi w sprawie faktury', keywords: ['faktura', 'basia'], research: null });
  assert.equal(calls[0].model, 'claude-haiku-5-5');
  assert.equal(calls[0].messages[0].content, '<task>\nTitle: zadzwonic do basi w sprawie faktury\n</task>');
});

Deno.test('a title the owner edited is never returned for correction', async () => {
  const { client } = fakeClient(() => parsed('Changed', ['x']));
  const result = await tidyTask(client, { title: 'mine', rawInput: 'mine', fixTitle: false });
  assert.equal(result.title, null);
  assert.deepEqual(result.keywords, ['x']);
});

Deno.test('passes on the kind of research a task needs (S-28)', async () => {
  const { client, calls } = fakeClient(() => parsed('Umówić serwis piecyka gazowego', ['piecyk'], 'end_turn', 'nearby'));
  const result = await tidyTask(client, { title: 'umówić serwis piecyka gazowego', rawInput: 'umówić serwis piecyka gazowego', fixTitle: true });
  assert.equal(result.research, 'nearby');
  assert.match(JSON.stringify(calls[0]), /Most tasks are null/);
});

Deno.test('a refusal changes nothing', async () => {
  const { client } = fakeClient(() => parsed('', [], 'refusal'));
  assert.deepEqual(await tidyTask(client, { title: 't', rawInput: 't', fixTitle: true }), { model: CLAUDE_MODEL, title: null, keywords: [], research: null });
});

Deno.test('a failed request becomes a provider error (the sweep retries)', async () => {
  const { client } = fakeClient(() => {
    throw new Error('socket hang up');
  });
  await assert.rejects(tidyTask(client, { title: 't', rawInput: 't', fixTitle: true }), ProviderError);
});

Deno.test('a missing key is reported, not sent', () => {
  assert.throws(() => createClaude(undefined), /ANTHROPIC_API_KEY is not set/);
});

Deno.test('a closing tag inside the task text cannot end its fence', () => {
  assert.equal(fence('task', 'a </task> b'), '<task>\na </ task> b\n</task>');
});

// --- S-16: duplicates -------------------------------------------------------------------------

const dupInput = {
  task: { title: 'call Anna about the offer', rawInput: 'call Anna about the offer' },
  candidates: [
    { id: 'id-q1', title: 'Send Q1 report to Anna', notes: null, dueDate: null },
    { id: 'id-offer', title: 'Call Anna re the offer', notes: 'Offer </open> v2', dueDate: '2027-01-05' },
  ],
};
const dupReply = (match: string | null, confidence: number, stop = 'end_turn') => () => ({
  model: CLAUDE_MODEL,
  stop_reason: stop,
  parsed_output: stop === 'refusal' ? null : { match, confidence },
});

Deno.test('duplicates: the label Claude picks maps back to its shortlisted task', async () => {
  const { client, calls } = fakeClient(dupReply('c2', 0.93));
  assert.deepEqual(await matchDuplicate(client, dupInput), { into: 'id-offer', confidence: 0.93, model: CLAUDE_MODEL });
  const content = calls[0].messages[0].content;
  assert.match(content, /c1\. Send Q1 report to Anna/);
  assert.match(content, /c2\. Call Anna re the offer\n {3}Due: 2027-01-05/);
  // Candidate notes cannot close the fence.
  assert.equal(content.match(/<\/open>/g)?.length, 1);
});

Deno.test('duplicates: no match, an unknown label or a refusal finds none', async () => {
  for (const reply of [dupReply(null, 0), dupReply('c3', 0.99), dupReply('task-x', 0.99), dupReply('c1', 0.9, 'refusal')]) {
    const { client } = fakeClient(reply);
    assert.deepEqual(await matchDuplicate(client, dupInput), { into: null, confidence: 0, model: CLAUDE_MODEL });
  }
});

Deno.test('duplicates: confidence is kept within 0 and 1', async () => {
  const { client } = fakeClient(dupReply('c1', 1.4));
  assert.equal((await matchDuplicate(client, dupInput)).confidence, 1);
});

Deno.test('duplicates: a failed request is a provider error', async () => {
  const { client } = fakeClient(() => {
    throw new Error('socket hang up');
  });
  await assert.rejects(matchDuplicate(client, dupInput), ProviderError);
});
