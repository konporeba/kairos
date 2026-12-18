import assert from 'node:assert/strict';
import type Anthropic from 'npm:@anthropic-ai/sdk@1.20.0';

import { ProviderError } from '../_shared/jev.ts';
import { base64Bytes, cleanMeetings, MAX_IMAGE_BYTES, readCalendar, readInput } from './read.ts';

const IMAGE = btoa('fake jpeg bytes');
const input = { image: IMAGE, mediaType: 'image/jpeg' as const, date: '2026-12-21' };

function fake(reply: () => unknown) {
  const calls: { model: string; messages: { content: unknown[] }[] }[] = [];
  const client = {
    messages: {
      parse: async (params: (typeof calls)[number]) => {
        calls.push(params);
        return reply();
      },
    },
  } as unknown as Anthropic;
  return { deps: { client: () => client }, calls };
}

Deno.test('accepts a JPEG, PNG or WebP with a date, and nothing else', () => {
  assert.deepEqual(readInput(input), input);
  assert.deepEqual(readInput({ ...input, mediaType: 'image/png' }), { ...input, mediaType: 'image/png' });
  assert.ok('problem' in readInput(null));
  assert.ok('problem' in readInput({ ...input, date: '21.12.2026' }));
  assert.ok('problem' in readInput({ ...input, mediaType: 'image/gif' }));
  assert.ok('problem' in readInput({ ...input, image: 'not base64!' }));
  assert.ok('problem' in readInput({ ...input, image: '' }));
});

Deno.test('refuses an image over 4 MB', () => {
  const big = 'A'.repeat(Math.ceil(((MAX_IMAGE_BYTES + 3) * 4) / 3));
  assert.ok(base64Bytes(big) > MAX_IMAGE_BYTES);
  assert.deepEqual(readInput({ ...input, image: big }), { problem: 'image is larger than 4 MB' });
  assert.equal(base64Bytes(btoa('abcd')), 4);
});

Deno.test('keeps only meetings with sensible times, sorted, without duplicates', () => {
  assert.deepEqual(
    cleanMeetings([
      { title: ' Standup ', start: '9:30', end: '09:45' },
      { title: 'Backwards', start: '11:00', end: '10:00' },
      { title: 'Zero', start: '12:00', end: '12:00' },
      { title: 'Bad', start: '25:00', end: '26:00' },
      { title: 'Late', start: '23:00', end: '24:00' },
      { title: 'Early', start: '08:00', end: '08:30' },
      { title: 'standup', start: '09:30', end: '09:45' },
      { start: '14:00', end: '15:00' },
    ]),
    [
      { title: 'Early', start: '08:00', end: '08:30' },
      { title: 'Standup', start: '09:30', end: '09:45' },
      { title: '', start: '14:00', end: '15:00' },
      { title: 'Late', start: '23:00', end: '23:59' },
    ],
  );
});

Deno.test('sends the image and the date to Claude Haiku and returns cleaned meetings', async () => {
  const { deps, calls } = fake(() => ({
    stop_reason: 'end_turn',
    parsed_output: {
      meetings: [
        { title: 'Review', start: '14:00', end: '15:00' },
        { title: 'Standup', start: '09:00', end: '09:15' },
      ],
      note: '',
    },
  }));
  const result = await readCalendar(deps, input);
  assert.deepEqual(result, {
    meetings: [
      { title: 'Standup', start: '09:00', end: '09:15' },
      { title: 'Review', start: '14:00', end: '15:00' },
    ],
  });
  assert.equal(calls[0].model, 'claude-haiku-5-5');
  const [image, text] = calls[0].messages[0].content as [{ source: { data: string; media_type: string } }, { text: string }];
  assert.equal(image.source.data, IMAGE);
  assert.equal(image.source.media_type, 'image/jpeg');
  assert.equal(text.text, 'Requested date: Monday 2026-12-21.');
});

Deno.test('passes on a note about uncertain readings', async () => {
  const { deps } = fake(() => ({ stop_reason: 'end_turn', parsed_output: { meetings: [], note: ' Afternoon was cut off. ' } }));
  assert.deepEqual(await readCalendar(deps, input), { meetings: [], note: 'Afternoon was cut off.' });
});

Deno.test('a refusal or unreadable answer is an error, never "no meetings"', async () => {
  for (const reply of [{ stop_reason: 'refusal', parsed_output: null }, { stop_reason: 'end_turn', parsed_output: null }]) {
    const { deps } = fake(() => reply);
    await assert.rejects(readCalendar(deps, input), (error) => error instanceof ProviderError);
  }
});

Deno.test('without a key it fails as a provider error, before calling anyone', async () => {
  const { createClaude } = await import('../_shared/claude.ts');
  await assert.rejects(
    readCalendar({ client: () => createClaude(undefined) }, input),
    (error) => error instanceof ProviderError && /ANTHROPIC_API_KEY/.test(error.message),
  );
});
