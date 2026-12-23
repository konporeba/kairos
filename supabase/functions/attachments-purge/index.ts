// attachments-purge (S-15): the nightly attachment clean-up (see purge.ts for what it deletes).
// Called only by the attachments-purge job (pg_cron, 03:30 UTC): POST { purge: true } with the
// x-kairos-cron header. Uses the service role: facts and marking go through
// public.attachment_purge_facts / public.attachment_mark_purged; files are deleted with the
// Storage API, never with SQL. Writes the job_runs row ('attachments-purge') for each owner.
// verify_jwt is off for this function (supabase/config.jsonc); the cron secret is checked here.
// Secrets: KAIROS_CRON_SECRET.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, CORS, json, sameSecret } from '../_shared/http.ts';
import { purge, type PurgeDeps, type PurgeFacts } from './purge.ts';

function deps(db: SupabaseClient): PurgeDeps {
  return {
    async facts() {
      const { data, error } = await db.rpc('attachment_purge_facts');
      if (error) throw new Error(`read attachments: ${error.message}`);
      return data as PurgeFacts;
    },
    async owners() {
      const { data, error } = await db.auth.admin.listUsers({ perPage: 100 });
      if (error) throw new Error(error.message);
      return data.users.map((u) => u.id);
    },
    async remove(paths) {
      const { error } = await db.storage.from('attachments').remove(paths);
      if (error) throw new Error(error.message);
    },
    async markPurged(paths) {
      const { data, error } = await db.rpc('attachment_mark_purged', { p_paths: paths });
      if (error) throw new Error(`mark purged: ${error.message}`);
      return (data as number | null) ?? 0;
    },
    async logRun(owner, status, detail) {
      const { error } = await db.from('job_runs').insert({ owner_id: owner, job_name: 'attachments-purge', status, detail, started_at: new Date().toISOString() });
      if (error) console.error('attachments-purge: could not record the run', error.message);
    },
    now: () => Date.now(),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const given = req.headers.get('x-kairos-cron');
  const expected = Deno.env.get('KAIROS_CRON_SECRET');
  if (!given || !expected || !sameSecret(given, expected)) return json({ error: 'unauthorised' }, 401);

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }

  try {
    return json(await purge(deps(db)));
  } catch (error) {
    console.error('attachments-purge: run failed', error instanceof Error ? error.message : error);
    return json({ error: 'purge failed' }, 500);
  }
});
