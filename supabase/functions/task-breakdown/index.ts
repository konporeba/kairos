// task-breakdown: POST { taskId } with the owner's JWT; returns { model, steps: [{ title }] },
// Claude's proposed next steps for that task (S-21, FR-009). Read-only: nothing is stored; the
// owner edits the proposal and saves it with public.save_breakdown. 404 for a task that is not
// the caller's open task; 503 on a provider failure. verify_jwt is off for this function
// (supabase/config.jsonc); the caller is checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { createClaude } from '../_shared/claude.ts';
import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { handle, type TaskContext } from './breakdown.ts';

type TaskRow = {
  id: string;
  title: string;
  raw_input: string;
  notes: string | null;
  due_date: string | null;
  list_id: string | null;
  parent_id: string | null;
  checklist: unknown;
};

/** The owner's live, open task and what Claude needs around it. The server key bypasses RLS: every query filters by owner. */
async function load(db: SupabaseClient, owner: string, taskId: string): Promise<TaskContext | null> {
  const { data, error } = await db
    .from('tasks')
    .select('id,title,raw_input,notes,due_date,list_id,parent_id,checklist')
    .eq('owner_id', owner)
    .eq('id', taskId)
    .is('deleted_at', null)
    .is('completed_at', null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const task = data as TaskRow;
  // A subtask's steps become its siblings, so its parent's other subtasks are the existing ones.
  const parentOfSteps = task.parent_id ?? task.id;
  const [subtasks, list] = await Promise.all([
    db.from('tasks').select('title').eq('owner_id', owner).eq('parent_id', parentOfSteps).neq('id', task.id).is('deleted_at', null),
    task.list_id
      ? db.from('lists').select('name').eq('owner_id', owner).eq('id', task.list_id).is('deleted_at', null).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (subtasks.error) throw new Error(subtasks.error.message);
  const checklist = Array.isArray(task.checklist)
    ? task.checklist.map((i) => (i && typeof i === 'object' ? (i as { text?: unknown }).text : null)).filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    : [];
  return {
    title: task.title,
    rawInput: task.raw_input,
    notes: task.notes,
    dueDate: task.due_date,
    listName: (list.data as { name?: string } | null)?.name ?? null,
    checklist,
    existing: (subtasks.data ?? []).map((s) => (s as { title: string }).title),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }
  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  const { status, body } = await handle(
    {
      client: () => createClaude(Deno.env.get('ANTHROPIC_API_KEY')),
      load: (o, id) => load(db, o, id),
    },
    owner,
    await req.json().catch(() => null),
  );
  return json(body, status);
});
