import assert from 'node:assert/strict';

import { createMcpHandler } from 'npm:@modelcontextprotocol/server@2.6.0';

import {
  type AgentChange,
  type AttachmentSummary,
  buildServer,
  completeTasks,
  createTasks,
  getTask,
  listTasks,
  type ListFilter,
  run,
  searchTasks,
  type TaskRow,
  ToolError,
  type ToolDeps,
} from './tools.ts';

function task(id: string, extra: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    title: `task ${id}`,
    raw_input: `task ${id}`,
    due_date: null,
    due_time: null,
    start_date: null,
    start_time: null,
    repeat_rule: null,
    repeat_from: 'due',
    parent_id: null,
    project_id: null,
    checklist: [],
    reminders: [],
    waiting_for: null,
    list_id: null,
    tag_ids: [],
    keywords: [],
    important: null,
    urgent: null,
    duration_minutes: null,
    field_source: {},
    completed_at: null,
    captured_at: '2027-01-10T09:00:00Z',
    board_status: 'todo',
    follow_up_on: null,
    ...extra,
  };
}

function fakeDeps(rows: TaskRow[] = [], attachments: AttachmentSummary[] = []) {
  const calls = { apply: [] as AgentChange[][], sorted: [] as string[][], lists: [] as ListFilter[], attachments: [] as string[][] };
  let n = 0;
  const deps: ToolDeps = {
    today: () => Promise.resolve('2027-01-11'),
    listTasks: (f) => {
      calls.lists.push(f);
      return Promise.resolve(rows.filter((r) => !f.parentId || r.parent_id === f.parentId).slice(f.offset, f.offset + f.limit));
    },
    tasksByIds: (ids) => Promise.resolve(rows.filter((r) => ids.includes(r.id))),
    attachmentsFor: (ids) => {
      calls.attachments.push(ids);
      return Promise.resolve(attachments.filter((a) => ids.includes(a.task_id)));
    },
    searchTaskIds: () => Promise.resolve(['00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001']),
    containers: () => Promise.resolve({ lists: [], folders: [], tags: [], projects: [] }),
    dayPlan: () => Promise.resolve({ plan: null, meetings: [], settings: null, tasks: [] }),
    apply: (changes) => {
      calls.apply.push(changes);
      return Promise.resolve({ batch_id: 'batch-1', tasks: [], changes: changes.length, skipped: [] });
    },
    sortCreated: (ids) => void calls.sorted.push(ids),
    newId: () => `00000000-0000-4000-8000-1000000000${String(++n).padStart(2, '0')}`,
  };
  return { deps, calls };
}

const ID = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

Deno.test('list_tasks pages: asks for one more row to know whether another page follows', async () => {
  const rows = [1, 2, 3].map((i) => task(ID(i)));
  const { deps, calls } = fakeDeps(rows);
  const first = await listTasks(deps, { status: 'open', limit: 2 });
  assert.deepEqual(first.tasks.map((t) => t.id), [ID(1), ID(2)]);
  assert.equal(first.next_cursor, '2');
  assert.equal(calls.lists[0].limit, 3);
  const second = await listTasks(deps, { status: 'open', limit: 2, cursor: '2' });
  assert.deepEqual(second.tasks.map((t) => t.id), [ID(3)]);
  assert.equal(second.next_cursor, null);
});

Deno.test('reads are trimmed: no sync stamps, sources or capture text', async () => {
  const { deps } = fakeDeps([task(ID(1), { field_source: { title: 'owner' }, repeat_rule: 'DTSTART:20270111\nRRULE:FREQ=DAILY;INTERVAL=1' })]);
  const [t] = (await listTasks(deps, { status: 'open', limit: 10 })).tasks;
  assert.equal('field_source' in t, false);
  assert.equal('raw_input' in t, false);
  assert.equal(t.repeats, true);
});

Deno.test('search_tasks keeps the ranking of the search and skips ids it cannot read', async () => {
  const { deps } = fakeDeps([task(ID(1)), task(ID(3))]);
  const result = await searchTasks(deps, { query: 'task', include_completed: false, limit: 50 });
  assert.deepEqual(result.tasks.map((t) => t.id), [ID(3), ID(1)]);
});

Deno.test('get_task returns the subtasks, and refuses an unknown task', async () => {
  const { deps } = fakeDeps([task(ID(1)), task(ID(2), { parent_id: ID(1) })]);
  const result = await getTask(deps, { task_id: ID(1) });
  assert.deepEqual(result.subtasks.map((t) => t.id), [ID(2)]);
  await assert.rejects(getTask(deps, { task_id: ID(9) }), ToolError);
});

Deno.test('create_tasks saves in one call with new ids, then hands them to the AI sort', async () => {
  const { deps, calls } = fakeDeps();
  const result = await createTasks(deps, { tasks: [{ title: 'call plumber', due_date: '2027-01-13' }, { title: 'buy milk' }] });
  assert.equal(calls.apply.length, 1);
  assert.deepEqual(calls.apply[0].map((c) => [c.op, c.fields?.title]), [['create', 'call plumber'], ['create', 'buy milk']]);
  assert.deepEqual(calls.sorted, [calls.apply[0].map((c) => c.task_id)]);
  assert.equal(result.batch_id, 'batch-1');
});

Deno.test('complete_tasks sends the next copy of a repeating task, and says when a series has ended', async () => {
  const weekly = 'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO';
  const { deps, calls } = fakeDeps([
    task(ID(1), { due_date: '2027-01-11', repeat_rule: weekly }),
    task(ID(2), { due_date: '2027-01-11', repeat_rule: `${weekly};UNTIL=20270112`, title: 'last one' }),
    task(ID(3)),
    task(ID(4), { due_date: '2027-01-11', repeat_rule: weekly, completed_at: '2027-01-11T08:00:00Z' }),
  ]);
  const result = await completeTasks(deps, { task_ids: [ID(1), ID(2), ID(3), ID(4), ID(1)] });
  const [changes] = calls.apply;
  assert.equal(changes.length, 4, 'a repeated id is completed once');
  assert.deepEqual((changes[0].repeat_copy as { fields: { due_date: string } }).fields.due_date, '2027-01-18');
  assert.equal(changes[1].repeat_copy, undefined);
  assert.equal(changes[3].repeat_copy, undefined, 'an already completed task gets no copy');
  assert.ok(result.notes.some((n) => n.includes('"last one"') && n.includes('ended')));
});

Deno.test('a failed save is the tool\'s error, not a crash', async () => {
  const { deps } = fakeDeps();
  deps.apply = () => Promise.reject(new Error('save: unknown list: x'));
  const result = await run(deps, createTasks, { tasks: [{ title: 'a' }] });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unknown list/);
});

// --- Through the MCP handler -----------------------------------------------------------------

async function call(deps: ToolDeps, method: string, params: unknown) {
  const handler = createMcpHandler(() => buildServer(deps));
  const response = await handler.fetch(
    new Request('http://localhost/functions/v1/kairos-mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const text = await response.text();
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data ? data.slice(6) : text) as { result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] }; error?: unknown };
}

Deno.test('the server lists its nine tools', async () => {
  const { deps } = fakeDeps();
  const reply = await call(deps, 'tools/list', {});
  assert.deepEqual(reply.result?.tools?.map((t) => t.name).sort(), [
    'complete_tasks', 'create_tasks', 'day_plan', 'delete_tasks', 'get_task', 'list_containers', 'list_tasks', 'search_tasks', 'update_tasks',
  ]);
});

Deno.test(`more than 50 tasks in one call is refused before anything is saved`, async () => {
  const { deps, calls } = fakeDeps();
  const reply = await call(deps, 'tools/call', {
    name: 'complete_tasks',
    arguments: { task_ids: Array.from({ length: 51 }, (_, i) => ID(i + 1)) },
  });
  assert.ok(reply.error !== undefined || reply.result?.isError === true);
  assert.equal(calls.apply.length, 0);
});

Deno.test('update_tasks refuses fields a tool may not set, and empty changes', async () => {
  const { deps, calls } = fakeDeps();
  for (const fields of [{ captured_at: '2027-01-01T00:00:00Z' }, {}]) {
    const reply = await call(deps, 'tools/call', { name: 'update_tasks', arguments: { changes: [{ task_id: ID(1), fields }] } });
    // Unknown keys are dropped by the schema, leaving no fields: refused either way.
    assert.ok(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(reply));
  }
  assert.equal(calls.apply.length, 0);
});

Deno.test('a call through the handler reaches the write path', async () => {
  const { deps, calls } = fakeDeps();
  const reply = await call(deps, 'tools/call', {
    name: 'update_tasks',
    arguments: { changes: [{ task_id: ID(1), fields: { start_date: '2027-01-12', start_time: '09:30', duration_minutes: 45 } }] },
  });
  assert.notEqual(reply.result?.isError, true, JSON.stringify(reply));
  assert.deepEqual(calls.apply[0], [{ op: 'update', task_id: ID(1), fields: { start_date: '2027-01-12', start_time: '09:30', duration_minutes: 45 } }]);
});

// --- S-15: notes and attachment names -------------------------------------------------------

const PDF: AttachmentSummary = { task_id: ID(1), name: 'Gwarancja.pdf', mime_type: 'application/pdf', size_bytes: 2000 };

Deno.test('get_task returns the notes and attachment names, types and sizes, never paths or links', async () => {
  const { deps, calls } = fakeDeps([task(ID(1), { notes: 'Bring the invoice' }), task(ID(2), { parent_id: ID(1), notes: 'sub' })], [PDF]);
  const result = await getTask(deps, { task_id: ID(1) });
  assert.equal(result.task.notes, 'Bring the invoice');
  assert.deepEqual(result.task.attachments, [{ name: 'Gwarancja.pdf', mime_type: 'application/pdf', size_bytes: 2000 }]);
  assert.equal(JSON.stringify(result).includes('file_path'), false);
  assert.deepEqual(calls.attachments, [[ID(1)]]);
  // Subtasks stay compact.
  assert.equal('notes' in result.subtasks[0], false);
});

Deno.test('search_tasks reads the attachments of all results in one call', async () => {
  const { deps, calls } = fakeDeps([task(ID(1)), task(ID(3), { notes: 'kocioł' })], [PDF]);
  const result = await searchTasks(deps, { query: 'task', include_completed: false, limit: 50 });
  assert.deepEqual(calls.attachments, [[ID(3), ID(1)]]);
  assert.deepEqual(result.tasks.map((t) => [t.id, t.notes, t.attachments.length]), [[ID(3), 'kocioł', 0], [ID(1), '', 1]]);
});

Deno.test('update_tasks and create_tasks accept notes; over 20,000 characters is refused', async () => {
  const { deps, calls } = fakeDeps();
  const ok = await call(deps, 'tools/call', { name: 'update_tasks', arguments: { changes: [{ task_id: ID(1), fields: { notes: 'Bring the invoice' } }] } });
  assert.notEqual(ok.result?.isError, true, JSON.stringify(ok));
  assert.deepEqual(calls.apply[0], [{ op: 'update', task_id: ID(1), fields: { notes: 'Bring the invoice' } }]);
  const created = await createTasks(deps, { tasks: [{ title: 'call bank', notes: 'Ask about the fee' }] });
  assert.ok(created);
  assert.deepEqual(calls.apply[1][0].fields, { title: 'call bank', notes: 'Ask about the fee' });
  const long = await call(deps, 'tools/call', { name: 'update_tasks', arguments: { changes: [{ task_id: ID(1), fields: { notes: 'x'.repeat(20001) } }] } });
  assert.ok(long.error !== undefined || long.result?.isError === true, JSON.stringify(long).slice(0, 200));
  assert.equal(calls.apply.length, 2);
});

Deno.test('search_tasks cuts long notes to 2,000 characters and says so; get_task gives them whole', async () => {
  const long = 'n'.repeat(5000);
  const { deps } = fakeDeps([task(ID(1), { notes: long }), task(ID(3), { notes: 'short' })]);
  const found = await searchTasks(deps, { query: 'task', include_completed: false, limit: 50 });
  const [short, cut] = found.tasks;
  assert.equal(cut.notes.length, 2000);
  assert.equal((cut as { notes_truncated?: boolean }).notes_truncated, true);
  assert.equal('notes_truncated' in short, false);
  assert.equal((await getTask(deps, { task_id: ID(1) })).task.notes, long);
});

Deno.test('list reads leave notes out; reads by id carry them', async () => {
  const { TASK_COLUMNS, TASK_LIST_COLUMNS } = await import('./tools.ts');
  assert.ok(TASK_COLUMNS.split(',').includes('notes'));
  assert.equal(TASK_LIST_COLUMNS.split(',').includes('notes'), false);
  assert.deepEqual(TASK_LIST_COLUMNS.split(','), TASK_COLUMNS.split(',').filter((c) => c !== 'notes'));
});
