// weekly-summary (S-27): writes the AI text of each week's summary (see write.ts). Callers:
// * the weekly-summary job (pg_cron, every 5 minutes while a week waits for its text):
//   POST { sweep: true } with the x-kairos-cron header → { ok, pending, failed, skipped };
// * the owner's device, with the owner's JWT: POST { week_start } → retries that week's text,
//   { status, summary_text } (200 when written, 503 when not yet).
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
// Secrets: ANTHROPIC_API_KEY, KAIROS_CRON_SECRET.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { createClaude } from '../_shared/claude.ts';
import { adminClient, CORS, json, ownerOf, sameSecret } from '../_shared/http.ts';
import { MAX_ATTEMPTS, retry, type ReviewRow, sweep, type SummaryDeps } from './write.ts';

const COLUMNS = 'id,owner_id,week_start,figures,summary_status,summary_attempts,summary_text';

// The server's key bypasses RLS: every read of one owner's row and every write filters on owner_id.
function deps(db: SupabaseClient): SummaryDeps {
  return {
    client: () => createClaude(Deno.env.get('ANTHROPIC_API_KEY')),
    async pending() {
      const { data, error } = await db.from('weekly_reviews').select(COLUMNS).eq('summary_status', 'pending').lt('summary_attempts', MAX_ATTEMPTS);
      if (error) throw new Error(`read pending weeks: ${error.message}`);
      return (data ?? []) as ReviewRow[];
    },
    async row(owner, weekStart) {
      const { data, error } = await db.from('weekly_reviews').select(COLUMNS).eq('owner_id', owner).eq('week_start', weekStart).maybeSingle();
      if (error) throw new Error(`read week: ${error.message}`);
      return (data as ReviewRow | null) ?? null;
    },
    async claimAttempt(id, owner, from, to) {
      const { data, error } = await db
        .from('weekly_reviews')
        .update({ summary_attempts: to })
        .eq('id', id)
        .eq('owner_id', owner)
        .eq('summary_attempts', from)
        .select('id');
      if (error) throw new Error(`claim attempt: ${error.message}`);
      return (data ?? []).length === 1;
    },
    async save(id, owner, fields, attempt) {
      let update = db.from('weekly_reviews').update(fields).eq('id', id).eq('owner_id', owner).neq('summary_status', 'ok');
      if (attempt !== undefined) update = update.eq('summary_attempts', attempt);
      const { error } = await update;
      if (error) throw new Error(`save summary: ${error.message}`);
    },
    async logRun(owner, status, detail) {
      const { error } = await db.from('job_runs').insert({ owner_id: owner, job_name: 'weekly-summary', status, detail, started_at: new Date().toISOString() });
      if (error) console.error('weekly-summary: could not record the run', error.message);
    },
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
  const body = await req.json().catch(() => null);

  const cronHeader = req.headers.get('x-kairos-cron');
  if (cronHeader !== null) {
    const expected = Deno.env.get('KAIROS_CRON_SECRET');
    if (!expected || !sameSecret(cronHeader, expected)) return json({ error: 'unauthorised' }, 401);
    try {
      return json(await sweep(deps(db)));
    } catch (error) {
      // Rows stay pending; the job posts again in 5 minutes.
      console.error('weekly-summary: sweep failed', error instanceof Error ? error.message : error);
      return json({ error: 'sweep failed' }, 500);
    }
  }

  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);
  try {
    const { status, body: reply } = await retry(deps(db), owner, body);
    return json(reply, status);
  } catch (error) {
    console.error('weekly-summary: retry failed', error instanceof Error ? error.message : error);
    return json({ error: 'retry failed' }, 503);
  }
});
