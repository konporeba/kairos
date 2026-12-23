import assert from 'node:assert/strict';

import { z } from 'npm:zod@4.6.7';

import { TOOL_SPECS } from './tools.ts';

Deno.test('TOOL_SPECS holds the 9 tools, keyed by name, with the writing ones marked', () => {
  const specs = Object.entries(TOOL_SPECS);
  assert.deepEqual(specs.map(([key]) => key), [
    'list_tasks', 'search_tasks', 'get_task', 'list_containers', 'day_plan',
    'create_tasks', 'update_tasks', 'complete_tasks', 'delete_tasks',
  ]);
  for (const [key, s] of specs) assert.equal(s.name, key);
  assert.deepEqual(specs.filter(([, s]) => s.writes).map(([key]) => key), ['create_tasks', 'update_tasks', 'complete_tasks', 'delete_tasks']);
  for (const [, s] of specs) assert.equal(s.annotations.readOnlyHint, !s.writes);
});

Deno.test('each schema converts to a JSON object schema (for Claude tool definitions)', () => {
  for (const s of Object.values(TOOL_SPECS)) {
    const json = z.toJSONSchema(s.schema) as { type?: string };
    assert.equal(json.type, 'object', s.name);
  }
});
