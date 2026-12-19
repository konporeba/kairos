// read-calendar: POST { image (base64), mediaType, date (the owner's today) } with the owner's JWT;
// returns the meetings Claude reads, each on the date the image shows:
// { meetings: [{ title, date, start, end }], note?, undated? }. It writes
// nothing (the device saves the meetings) and never stores or logs the image.
// verify_jwt is off for this function (supabase/config.jsonc); the caller is checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { createClaude } from '../_shared/claude.ts';
import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { ProviderError } from '../_shared/jev.ts';
import { MAX_IMAGE_BYTES, readCalendar, readInput } from './read.ts';

const MAX_BODY_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }
  if (!(await ownerOf(db, req))) return json({ error: 'unauthorised' }, 401);

  // Refuse oversized bodies before reading them (4 MB of image is ~5.6 MB of base64).
  if (Number(req.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) return json({ error: 'image is larger than 4 MB' }, 413);

  const input = readInput(await req.json().catch(() => null));
  if ('problem' in input) return json({ error: input.problem }, 400);

  try {
    return json(await readCalendar({ client: () => createClaude(Deno.env.get('ANTHROPIC_API_KEY')) }, input));
  } catch (error) {
    const message = error instanceof ProviderError ? `${error.provider}: ${error.message}` : 'reading failed';
    console.error('read-calendar:', message); // never the image
    return json({ error: message }, 503);
  }
});
