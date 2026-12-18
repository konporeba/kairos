import assert from 'node:assert/strict';

import { buildJevRequest, callJev, JEV_MODEL, parseJevAnswers, ProviderError } from './jev.ts';

const task = { title: 'Call Bob about the invoice', rawInput: 'call bob re invoice frday', dueDate: null };
const lists = [
  { id: 'L-work', name: 'Work' },
  { id: 'L-home', name: 'Home' },
];
const tags = [
  { id: 'T-client', name: 'client' },
  { id: 'T-phone', name: 'phone' },
];
const all = { list: true, tags: true, important: true, urgent: true };

Deno.test('asks about every field the owner left, with the pinned model', () => {
  const req = buildJevRequest(task, lists, tags, '2026-12-15', all)!;
  assert.equal(req.body.model, JEV_MODEL);
  assert.deepEqual(Object.keys(req.body.questions).sort(), ['important', 'list', 'tag_0', 'tag_1', 'urgent']);
  assert.deepEqual([...req.listKeys], [['inbox', null], ['list_0', 'L-work'], ['list_1', 'L-home']]);
  assert.match(req.body.state, /Today: 2026-12-15/);
  assert.match(req.body.state, /Captured as: call bob re invoice frday/);
});

Deno.test('skips fields the owner set, and returns null when nothing is left to ask', () => {
  const req = buildJevRequest(task, lists, tags, '2026-12-15', { list: false, tags: true, important: false, urgent: true })!;
  assert.deepEqual(Object.keys(req.body.questions).sort(), ['tag_0', 'tag_1', 'urgent']);
  assert.equal(buildJevRequest(task, lists, tags, '2026-12-15', { list: false, tags: false, important: false, urgent: false }), null);
  // No lists and no tags yet: only the priority questions.
  const bare = buildJevRequest(task, [], [], '2026-12-15', all)!;
  assert.deepEqual(Object.keys(bare.body.questions).sort(), ['important', 'urgent']);
});

Deno.test('reads choices, tag probabilities and yes/no answers', () => {
  const req = buildJevRequest(task, lists, tags, '2026-12-15', all)!;
  const result = parseJevAnswers(
    {
      model: 'jev-1.14.0',
      answers: {
        list: { type: 'choice', choice: 'list_0', confidence: 0.93, probabilities: {} },
        tag_0: { type: 'noul', noul: 0.8 },
        tag_1: { type: 'noul', noul: 0.97 },
        important: { type: 'choice', choice: 'yes', confidence: 0.71 },
        urgent: { type: 'choice', choice: 'no', confidence: 0.95 },
      },
    },
    req,
  );
  assert.deepEqual(result, {
    model: 'jev-1.14.0',
    list: { value: 'L-work', confidence: 0.93 },
    tags: [
      { id: 'T-client', probability: 0.8 },
      { id: 'T-phone', probability: 0.97 },
    ],
    important: { value: true, confidence: 0.71 },
    urgent: { value: false, confidence: 0.95 },
  });
});

Deno.test('Inbox maps to no list', () => {
  const req = buildJevRequest(task, lists, [], '2026-12-15', { list: true, tags: false, important: false, urgent: false })!;
  const result = parseJevAnswers({ answers: { list: { type: 'choice', choice: 'inbox', confidence: 0.99 } } }, req);
  assert.deepEqual(result.list, { value: null, confidence: 0.99 });
});

Deno.test('a malformed reply is an error, not a guess', () => {
  const req = buildJevRequest(task, lists, tags, '2026-12-15', all)!;
  assert.throws(() => parseJevAnswers({}, req), ProviderError);
  assert.throws(() => parseJevAnswers({ answers: { list: { type: 'choice', choice: 'list_9', confidence: 0.9 } } }, req), /unknown list/);
  assert.throws(() => parseJevAnswers({ answers: { tag_0: { type: 'noul', noul: 1.4 } } }, req), /invalid probability/);
  assert.throws(() => parseJevAnswers({ answers: { urgent: { type: 'choice', choice: 'maybe', confidence: 0.9 } } }, req), /yes\/no/);
});

Deno.test('callJev sends the key and reports HTTP failures by status', async () => {
  let seen: Request | undefined;
  const ok = (async (input: string | URL | Request, init?: RequestInit) => {
    seen = new Request(input, init);
    return new Response(JSON.stringify({ answers: {} }), { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await callJev('test-key', { model: JEV_MODEL, state: 's', questions: {} }, { fetchImpl: ok }), { answers: {} });
  assert.equal(seen?.headers.get('Authorization'), 'Bearer test-key');

  const failing = (status: number) => (async () => new Response('no', { status })) as typeof fetch;
  await assert.rejects(callJev('k', { model: JEV_MODEL, state: 's', questions: {} }, { fetchImpl: failing(401) }), (e: ProviderError) => e.status === 401 && /key rejected/.test(e.message));
  await assert.rejects(callJev('k', { model: JEV_MODEL, state: 's', questions: {} }, { fetchImpl: failing(529) }), /overloaded/);
  await assert.rejects(callJev(undefined, { model: JEV_MODEL, state: 's', questions: {} }, { fetchImpl: ok }), /TYPESAFE_API_KEY is not set/);
  const offline = (async () => {
    throw new TypeError('network down');
  }) as typeof fetch;
  await assert.rejects(callJev('k', { model: JEV_MODEL, state: 's', questions: {} }, { fetchImpl: offline }), /unreachable/);
});
