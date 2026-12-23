// task-research: researches a task on the web (S-28 + S-29, FR-036/FR-037). Two callers:
// * the owner's device, right after public.start_research: POST { runId } with the owner's JWT.
//   Claims that run and researches it. 400 bad input, 404 a missing or foreign run, 409 a run
//   already claimed or finished, 503 when the AI service failed (the run is saved as failed).
// * the research-sweep job (pg_cron + pg_net, every 5 min): POST { sweep: true } with the
//   x-kairos-cron header. Claims up to 3 runs the app didn't finish and records the sweep in
//   job_runs, even with nothing to do, so a failing or silent sweep shows as a warning.
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { createClaude } from '../_shared/claude.ts';
import { adminClient, CORS, json, ownerOf, sameSecret } from '../_shared/http.ts';
import { handleRun, type HandleDeps, type ResearchSettings, type RunRow, sweep } from './research.ts';

const RUN_COLUMNS = 'id,owner_id,task_id,kind,query,attempt';

function deps(db: SupabaseClient): HandleDeps {
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  return {
    // The research call waits on web search: one client, its own timeouts per request.
    client: () => createClaude(Deno.env.get('ANTHROPIC_API_KEY')),
    clock: () => Date.now(),
    now: () => new Date(),
    async find(runId) {
      const result = await db.from('research_runs').select('id,owner_id').eq('id', runId).maybeSingle();
      return check(result, 'read run') as Pick<RunRow, 'id' | 'owner_id'> | null;
    },
    async claim(runId, isSweep) {
      const result = await db.rpc('claim_research', { p_run: runId, p_sweep: isSweep }).select(RUN_COLUMNS);
      return (check(result, 'claim runs') ?? []) as unknown as RunRow[];
    },
    // The server key bypasses RLS: every query filters by the run's owner.
    async load(run) {
      const [task, settings] = await Promise.all([
        db.from('tasks').select('title,raw_input,notes,list_id').eq('owner_id', run.owner_id).eq('id', run.task_id).is('deleted_at', null).maybeSingle(),
        db.from('owner_settings').select('home_area,research_radius_km,time_zone').eq('owner_id', run.owner_id).maybeSingle(),
      ]);
      const t = check(task, 'read task') as { title: string; raw_input: string; notes: string | null; list_id: string | null } | null;
      const s = check(settings, 'read settings') as { home_area: string | null; research_radius_km: number; time_zone: string } | null;
      let listName: string | null = null;
      if (t?.list_id) {
        const list = await db.from('lists').select('name').eq('owner_id', run.owner_id).eq('id', t.list_id).is('deleted_at', null).maybeSingle();
        listName = (list.data as { name?: string } | null)?.name ?? null;
      }
      let timeZone = s?.time_zone || 'Europe/Warsaw';
      try {
        new Intl.DateTimeFormat('en-CA', { timeZone });
      } catch {
        timeZone = 'Europe/Warsaw';
      }
      const researchSettings: ResearchSettings = { homeArea: s?.home_area ?? null, radiusKm: s?.research_radius_km ?? 25, timeZone };
      return { task: t ? { title: t.title, rawInput: t.raw_input, listName, notes: t.notes } : null, settings: researchSettings };
    },
    async save(run, outcome) {
      const fields = 'result' in outcome
        ? { status: 'done', result: outcome.result, model: outcome.model, error: null }
        : { status: 'failed', result: null, model: outcome.model ?? null, error: outcome.error };
      // Only while still running: a run the sweep already failed stays failed.
      check(await db.from('research_runs').update(fields).eq('id', run.id).eq('status', 'running'), 'save run');
    },
    async owners() {
      const { data, error } = await db.auth.admin.listUsers({ perPage: 50 });
      if (error) throw new Error(`list owners: ${error.message}`);
      return data.users.map((u) => u.id);
    },
    async logRun(row) {
      check(await db.from('job_runs').insert(row), 'record sweep');
    },
  };
}

// A stray rejection must not kill the worker mid-run (the run would wait for the sweep's retry).
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('task-research: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }

  const cronHeader = req.headers.get('x-kairos-cron');
  if (cronHeader !== null) {
    const expected = Deno.env.get('KAIROS_CRON_SECRET');
    if (!expected || !sameSecret(cronHeader, expected)) return json({ error: 'unauthorised' }, 401);
    try {
      return json(await sweep(deps(db)));
    } catch (error) {
      console.error('research-sweep: failed', error instanceof Error ? error.message : String(error));
      return json({ error: 'sweep failed' }, 500);
    }
  }

  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  const { status, body } = await handleRun(deps(db), owner, await req.json().catch(() => null));
  return json(body, status);
});
