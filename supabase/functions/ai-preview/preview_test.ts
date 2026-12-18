import assert from 'node:assert/strict';

import type { JevRequest } from '../_shared/jev.ts';
import { bandsFrom } from '../ai-sort/sort.ts';
import { type PreviewDeps, previewFor, readInput } from './preview.ts';

const lists = [
  { id: 'L-home', name: 'Home' },
  { id: 'L-work', name: 'Work' },
];
const tags = [
  { id: 'T-client', name: 'client' },
  { id: 'T-calls', name: 'calls' },
  { id: 'T-errand', name: 'errand' },
];

function deps(answers: Record<string, unknown>, seen: JevRequest['body'][] = []): PreviewDeps {
  return {
    context: async () => ({ lists, tags, bands: bandsFrom([]) }),
    jev: async (body) => {
      seen.push(body);
      return { model: 'jev-1.14.0', answers };
    },
    today: () => '2026-12-18',
  };
}

const input = { title: 'call bob re invoice', rawInput: 'call bob re invoice', dueDate: null, ownerSet: [] };

Deno.test('reads only a usable request', () => {
  assert.deepEqual(readInput({ title: ' call bob ', rawInput: 'call bob', dueDate: '2026-12-19', ownerSet: ['list_id', 3] }), {
    title: 'call bob',
    rawInput: 'call bob',
    dueDate: '2026-12-19',
    ownerSet: ['list_id'],
  });
  assert.equal(readInput({ title: 'ab', rawInput: 'ab' }), null, 'too short to preview');
  assert.equal(readInput({ title: 'x'.repeat(501), rawInput: 'x' }), null, 'too long');
  assert.equal(readInput(null), null);
  assert.equal(readInput({ title: 'call bob', rawInput: 'call bob', dueDate: 'friday' })?.dueDate, null, 'a bad date is dropped');
});

Deno.test('chips by band: applied, suggested, and nothing below', async () => {
  const preview = await previewFor(
    deps({
      list: { type: 'choice', choice: 'list_1', confidence: 0.95 },
      tag_0: { type: 'noul', noul: 0.92 },
      tag_1: { type: 'noul', noul: 0.7 },
      tag_2: { type: 'noul', noul: 0.2 },
      important: { type: 'choice', choice: 'yes', confidence: 0.8 },
      urgent: { type: 'choice', choice: 'yes', confidence: 0.5 },
    }),
    'owner-1',
    input,
  );
  assert.deepEqual(preview, {
    model: 'jev-1.14.0',
    list: { id: 'L-work', confidence: 0.95, kind: 'applied' },
    tags: [
      { id: 'T-client', probability: 0.92, kind: 'applied' },
      { id: 'T-calls', probability: 0.7, kind: 'suggested' },
    ],
    important: { value: true, confidence: 0.8, kind: 'suggested' },
  });
});

Deno.test('no chip for Inbox or for "not important"', async () => {
  const preview = await previewFor(
    deps({
      list: { type: 'choice', choice: 'inbox', confidence: 0.99 },
      important: { type: 'choice', choice: 'no', confidence: 0.99 },
    }),
    'owner-1',
    input,
  );
  assert.deepEqual(preview, { model: 'jev-1.14.0', tags: [] });
});

Deno.test('does not ask about what the owner already chose', async () => {
  const seen: JevRequest['body'][] = [];
  await previewFor(deps({}, seen), 'owner-1', { ...input, ownerSet: ['list_id', 'tag_ids', 'important'] });
  assert.deepEqual(Object.keys(seen[0].questions), ['urgent']);

  const none: JevRequest['body'][] = [];
  const preview = await previewFor(deps({}, none), 'owner-1', { ...input, ownerSet: ['list_id', 'tag_ids', 'important', 'urgent'] });
  assert.equal(none.length, 0, 'nothing to ask, no call');
  assert.deepEqual(preview, { model: null, tags: [] });
});
