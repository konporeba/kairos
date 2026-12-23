import assert from 'node:assert/strict';

import { inBackground } from './background.ts';

Deno.test('a failed AI sort after create is logged, never thrown to the tool', async () => {
  const logged: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    await inBackground(() => Promise.reject(new Error('provider down')), 'AI sort of created tasks', undefined);
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
  assert.match(String((logged[0] as unknown[])[0]), /AI sort of created tasks failed/);
});

Deno.test('with Supabase background tasks the work is handed over, not awaited', async () => {
  const handed: Promise<unknown>[] = [];
  let ran = false;
  await inBackground(async () => void (ran = true), 'work', { waitUntil: (p) => void handed.push(p) });
  assert.equal(handed.length, 1);
  await handed[0];
  assert.equal(ran, true);
});
