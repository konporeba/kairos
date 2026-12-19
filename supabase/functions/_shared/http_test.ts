import assert from 'node:assert/strict';

import { today } from './http.ts';

Deno.test("today() follows the owner's time zone and falls back to Warsaw (review F10)", () => {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  assert.match(today('America/Los_Angeles'), iso);
  assert.equal(today('Not/AZone'), today());
  assert.equal(today(null), today('Europe/Warsaw'));
});
