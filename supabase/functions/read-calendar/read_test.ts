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
  const T = '2026-12-21';
  assert.deepEqual(
    cleanMeetings(
      [
        { title: ' Standup ', date: T, start: '9:30', end: '09:45' },
        { title: 'Backwards', date: T, start: '11:00', end: '10:00' },
        { title: 'Zero', date: T, start: '12:00', end: '12:00' },
        { title: 'Bad', date: T, start: '25:00', end: '26:00' },
        { title: 'Late', date: T, start: '23:00', end: '24:00' },
        { title: 'Early', date: T, start: '08:00', end: '08:30' },
        { title: 'standup', date: T, start: '09:30', end: '09:45' },
        { date: T, start: '14:00', end: '15:00' },
      ],
      T,
    ).meetings,
    [
      { title: 'Early', date: T, start: '08:00', end: '08:30' },
      { title: 'Standup', date: T, start: '09:30', end: '09:45' },
      { title: '', date: T, start: '14:00', end: '15:00' },
      { title: 'Late', date: T, start: '23:00', end: '23:59' },
    ],
  );
});

Deno.test('keeps each meeting on the date the image shows, never on today by default', () => {
  const today = '2026-12-19';
  const result = cleanMeetings(
    [
      { title: 'Tue sync', date: '2026-12-22', start: '10:00', end: '11:00' },
      { title: 'Mon standup', date: '2026-12-21', start: '09:00', end: '09:15' },
      { title: 'Same slot, other day', date: '2026-12-22', start: '09:00', end: '09:15' },
    ],
    today,
  );
  assert.deepEqual(result, {
    meetings: [
      { title: 'Mon standup', date: '2026-12-21', start: '09:00', end: '09:15' },
      { title: 'Same slot, other day', date: '2026-12-22', start: '09:00', end: '09:15' },
      { title: 'Tue sync', date: '2026-12-22', start: '10:00', end: '11:00' },
    ],
    undated: false,
    dropped: 0,
  });
});

Deno.test('a meeting with no date goes on today and is flagged; past, far-off or invalid dates are dropped', () => {
  const today = '2026-12-19';
  const result = cleanMeetings(
    [
      { title: 'No date', date: '', start: '09:00', end: '10:00' },
      { title: 'Yesterday', date: '2026-12-18', start: '09:00', end: '10:00' },
      { title: 'Far off', date: '2027-03-01', start: '09:00', end: '10:00' },
      { title: 'Not a day', date: '2026-02-30', start: '09:00', end: '10:00' },
      { title: 'Last allowed', date: '2027-02-19', start: '09:00', end: '10:00' },
    ],
    today,
  );
  assert.deepEqual(result.meetings, [
    { title: 'No date', date: today, start: '09:00', end: '10:00' },
    { title: 'Last allowed', date: '2027-02-19', start: '09:00', end: '10:00' },
  ]);
  assert.equal(result.undated, true);
  assert.equal(result.dropped, 3);
});

Deno.test("sends the image and today's date to Claude Haiku and returns dated meetings", async () => {
  const { deps, calls } = fake(() => ({
    stop_reason: 'end_turn',
    parsed_output: {
      meetings: [
        { title: 'Review', date: '2026-12-21', start: '14:00', end: '15:00' },
        { title: 'Standup', date: '2026-12-21', start: '09:00', end: '09:15' },
      ],
      note: '',
    },
  }));
  const result = await readCalendar(deps, { ...input, date: '2026-12-19' });
  assert.deepEqual(result, {
    meetings: [
      { title: 'Standup', date: '2026-12-21', start: '09:00', end: '09:15' },
      { title: 'Review', date: '2026-12-21', start: '14:00', end: '15:00' },
    ],
  });
  assert.equal(calls[0].model, 'claude-haiku-5-5');
  const [image, text] = calls[0].messages[0].content as [{ source: { data: string; media_type: string } }, { text: string }];
  assert.equal(image.source.data, IMAGE);
  assert.equal(image.source.media_type, 'image/jpeg');
  assert.equal(text.text, 'Today is Saturday 2026-12-19.');
});

Deno.test('says when the image had no date or meetings were skipped', async () => {
  const { deps } = fake(() => ({
    stop_reason: 'end_turn',
    parsed_output: {
      meetings: [
        { title: 'Undated', date: '', start: '09:00', end: '10:00' },
        { title: 'Old', date: '2026-01-05', start: '09:00', end: '10:00' },
      ],
      note: 'No date visible.',
    },
  }));
  assert.deepEqual(await readCalendar(deps, input), {
    meetings: [{ title: 'Undated', date: '2026-12-21', start: '09:00', end: '10:00' }],
    note: 'No date visible. Skipped 1 meeting on past or far-off dates.',
    undated: true,
  });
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
