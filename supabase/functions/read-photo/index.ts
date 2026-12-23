// read-photo: reads a captured photo onto its task with the app's AI (S-14, FR-005). Two callers:
// * the owner's device, right after the photo's attachment row syncs: POST { attachmentId } with
//   the owner's JWT. Claims that attachment's reading and runs it. 400 bad input, 404 no reading
//   (yet) or another owner's, 409 already being read or finished, 503 when the AI service failed
//   (the reading is given back for the sweep, or failed on its last attempt).
// * the photo-reading job (pg_cron + pg_net, every 5 min): POST { sweep: true } with the
//   x-kairos-cron header. Claims up to 3 readings the app didn't finish and records the sweep in
//   job_runs, even with nothing to do, so a failing or silent sweep shows as a warning.
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { deps } from './deps.ts';
import { cronCaller, handleReading, sweep } from './handler.ts';

// A stray rejection must not kill the worker mid-reading (it would wait for the sweep's retry).
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('read-photo: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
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

  const caller = cronCaller(req.headers.get('x-kairos-cron'), Deno.env.get('KAIROS_CRON_SECRET'));
  if (caller === 'refused') return json({ error: 'unauthorised' }, 401);
  if (caller === 'cron') {
    try {
      return json(await sweep(deps(db)));
    } catch (error) {
      console.error('photo-reading: sweep failed', error instanceof Error ? error.message : String(error));
      return json({ error: 'sweep failed' }, 500);
    }
  }

  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  const { status, body } = await handleReading(deps(db), owner, await req.json().catch(() => null));
  return json(body, status);
});
