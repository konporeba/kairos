// report-takeaways: POST { range, sections: [{ section, inputs }] } with the owner's JWT; returns
// { takeaways: [{ id, range, section, text, inputs, model, written_at, updated_at }] }, one per
// section Claude wrote a line for, stored in report_takeaways (and synced to every device).
// On a provider failure: 503 and nothing stored. verify_jwt is off for this function
// (supabase/config.jsonc); the caller is checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { createClaude } from '../_shared/claude.ts';
import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { handle, MAX_INPUT_BYTES, type StoredTakeaway } from './write.ts';

const COLUMNS = 'id,range,section,text,inputs,model,written_at,updated_at';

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
  // The figures are a few KB; refuse anything far larger before reading it.
  if (Number(req.headers.get('Content-Length') ?? 0) > MAX_INPUT_BYTES + 4 * 1024) return json({ error: 'inputs are larger than 16 KB' }, 400);

  const { status, body } = await handle(
    {
      client: () => createClaude(Deno.env.get('ANTHROPIC_API_KEY')),
      // The server's key bypasses RLS: every row carries the caller's owner_id, and the conflict
      // key includes it, so another owner's rows are never touched.
      store: async (rows) => {
        const { data, error } = await db
          .from('report_takeaways')
          .upsert(rows, { onConflict: 'owner_id,range,section' })
          .select(COLUMNS);
        if (error) throw new Error(error.message);
        return (data ?? []) as StoredTakeaway[];
      },
    },
    owner,
    await req.json().catch(() => null),
  );
  return json(body, status);
});
