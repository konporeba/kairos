// ai-preview: what the AI would decide for text the owner is still typing (S-04 phase 4).
// POST { title, rawInput, dueDate, ownerSet } with the owner's JWT; returns list, tags and
// priority chips by confidence band. Read-only: it never writes. The device debounces calls
// (600 ms after the last keystroke, at least 3 characters, the previous call aborted).
// verify_jwt is off for this function (supabase/config.jsonc); the caller is checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, AI_TAG_LIMIT, CORS, json, ownerOf, today } from '../_shared/http.ts';
import { callJev, type Named, ProviderError } from '../_shared/jev.ts';
import { bandsFrom } from '../ai-sort/sort.ts';
import { type PreviewDeps, previewFor, readInput } from './preview.ts';

const PREVIEW_TIMEOUT_MS = 5_000;

function deps(db: SupabaseClient): PreviewDeps {
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  return {
    async context(owner) {
      const [lists, tags, thresholds, settings] = await Promise.all([
        db.from('lists').select('id,name').eq('owner_id', owner).is('deleted_at', null).order('name'),
        db.rpc('ai_sort_tags', { p_owner: owner, p_limit: AI_TAG_LIMIT }),
        db.from('ai_thresholds').select('field_group,auto_at,suggest_at').eq('owner_id', owner),
        db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle(),
      ]);
      return {
        lists: check(lists, 'read lists') as Named[],
        tags: (check(tags, 'read tags') ?? []) as Named[],
        bands: bandsFrom(check(thresholds, 'read thresholds') ?? []),
        timeZone: (settings.data as { time_zone?: string } | null)?.time_zone ?? undefined,
      };
    },
    jev: (body) => callJev(Deno.env.get('TYPESAFE_API_KEY'), body, { timeoutMs: PREVIEW_TIMEOUT_MS }),
    today,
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

  const input = readInput(await req.json().catch(() => null));
  if (!input) return json({ error: 'title (3 to 500 characters) and rawInput are required' }, 400);

  try {
    return json(await previewFor(deps(db), owner, input));
  } catch (error) {
    // No preview is never a problem: the capture still saves and ai-sort runs after it.
    const message = error instanceof ProviderError ? `${error.provider}: ${error.message}` : 'preview failed';
    console.error('ai-preview:', error instanceof Error ? error.message : error);
    return json({ error: message }, 503);
  }
});
