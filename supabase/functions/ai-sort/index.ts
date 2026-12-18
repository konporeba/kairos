// ai-sort: sorts new tasks with AI (S-04). Two callers:
// * the owner's device, right after new captures sync: POST { taskIds, force? } with the
//   owner's JWT. Sorts those tasks only.
// * the ai-sort-sweep job (pg_cron + pg_net, every 5 min): POST { sweep: true } with the
//   x-kairos-cron header. Sorts every owner's unsorted tasks (oldest 20 each) and records the
//   run in job_runs, so a failing or silent sweep shows as a warning in the app.
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { callJev, type Named } from '../_shared/jev.ts';
import { createClaude, tidyTask } from '../_shared/claude.ts';
import { bandsFrom, type SortDeps, sortOwnerTasks, sweepRun, type TaskRow } from './sort.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 50;
const SWEEP_LIMIT = 20;
const TASK_COLUMNS = 'id,title,raw_input,due_date,list_id,tag_ids,important,urgent,keywords,field_source,field_edited_at';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function secretKey(): string {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) {
    try {
      const parsed = JSON.parse(keys) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // fall through to the legacy key
    }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!legacy) throw new Error('No Supabase secret key in the environment');
  return legacy;
}

/** Compares in time independent of where the strings differ. */
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date());
}

function deps(db: SupabaseClient): SortDeps {
  let claude: ReturnType<typeof createClaude> | undefined;
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  return {
    async claim(owner, ids, force, limit) {
      const result = await db.rpc('claim_ai_sort', { p_owner: owner, p_ids: ids, p_force: force, p_limit: limit }).select(TASK_COLUMNS);
      return check(result, 'claim tasks') as unknown as TaskRow[];
    },
    async context(owner) {
      const [lists, tags, thresholds] = await Promise.all([
        db.from('lists').select('id,name').eq('owner_id', owner).is('deleted_at', null).order('name'),
        db.from('tags').select('id,name').eq('owner_id', owner).is('deleted_at', null).order('name'),
        db.from('ai_thresholds').select('field_group,auto_at,suggest_at').eq('owner_id', owner),
      ]);
      return {
        lists: check(lists, 'read lists') as Named[],
        tags: check(tags, 'read tags') as Named[],
        bands: bandsFrom(check(thresholds, 'read thresholds') ?? []),
      };
    },
    jev: (body) => callJev(Deno.env.get('TYPESAFE_API_KEY'), body),
    async tidy(input) {
      claude ??= createClaude(Deno.env.get('ANTHROPIC_API_KEY'));
      return await tidyTask(claude, input);
    },
    async apply(owner, taskId, decisions, batch) {
      check(await db.rpc('apply_ai_sort', { p_owner: owner, p_task: taskId, p_decisions: decisions, p_batch: batch }), 'save AI changes');
    },
    async finish(owner, taskId, ok) {
      check(await db.rpc('finish_ai_sort', { p_owner: owner, p_task: taskId, p_ok: ok }), 'finish sort');
    },
    today,
    newId: () => crypto.randomUUID(),
  };
}

/**
 * Moves the owner's confidence bars from their latest corrections (migration
 * 20261218090000) before sorting, so the next decisions use them. A failure only delays
 * learning; it never stops sorting.
 */
async function learn(db: SupabaseClient, owner: string): Promise<void> {
  const { error } = await db.rpc('adjust_ai_thresholds', { p_owner: owner });
  if (error) console.error('ai-sort: could not adjust thresholds', error.message);
}

async function sweep(db: SupabaseClient): Promise<Response> {
  const { data, error } = await db.auth.admin.listUsers({ perPage: 50 });
  if (error) return json({ error: 'could not list owners' }, 500);
  const d = deps(db);
  const results = [];
  for (const user of data.users) {
    const startedAt = new Date().toISOString();
    await learn(db, user.id);
    const report = await sortOwnerTasks(d, user.id, { limit: SWEEP_LIMIT });
    const run = sweepRun(report);
    const { error: logError } = await db.from('job_runs').insert({
      owner_id: user.id,
      job_name: 'ai-sort-sweep',
      status: run.status,
      detail: run.detail,
      started_at: startedAt,
    });
    if (logError) console.error('ai-sort-sweep: could not record the run', logError.message);
    results.push({ claimed: report.claimed, sorted: report.sorted, failed: report.failed });
  }
  return json({ owners: results.length, results });
}

// A stray rejection must not kill the worker mid-run (tasks would stay claimed for 2 minutes).
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('ai-sort: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let db: SupabaseClient;
  try {
    db = createClient(Deno.env.get('SUPABASE_URL') ?? '', secretKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch {
    return json({ error: 'server not configured' }, 500);
  }

  const body = (await req.json().catch(() => ({}))) as { taskIds?: unknown; force?: unknown; sweep?: unknown };

  const cronHeader = req.headers.get('x-kairos-cron');
  if (cronHeader !== null) {
    const expected = Deno.env.get('KAIROS_CRON_SECRET');
    if (!expected || !sameSecret(cronHeader, expected)) return json({ error: 'unauthorised' }, 401);
    return await sweep(db);
  }

  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const { data: auth, error: authError } = token ? await db.auth.getUser(token) : { data: null, error: true };
  if (authError || !auth?.user) return json({ error: 'unauthorised' }, 401);

  const ids = Array.isArray(body.taskIds) ? body.taskIds.filter((id): id is string => typeof id === 'string' && UUID.test(id)) : [];
  if (ids.length === 0 || ids.length > MAX_IDS) return json({ error: `taskIds: 1 to ${MAX_IDS} task ids` }, 400);

  await learn(db, auth.user.id);
  const report = await sortOwnerTasks(deps(db), auth.user.id, { ids, force: body.force === true, limit: ids.length });
  return json({ claimed: report.claimed, sorted: report.sorted, failed: report.failed });
});
