// send-reminders: every notification Kairos sends goes through here (S-10). Callers:
// * the owner's device, with the owner's JWT:
//   - POST { publicKey: true } → { publicKey }: the VAPID public key the device subscribes with
//     (derived from the VAPID_PRIVATE_JWK secret, so no build-time setting is needed);
//   - POST { test: true } → sends "Kairos test" to all the owner's devices, { devices: [...] }.
// * the reminders job (pg_cron, phase 2): POST { sweep: true } with the x-kairos-cron header.
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
// Secrets: VAPID_PRIVATE_JWK (P-256 private JWK), VAPID_SUBJECT (mailto:…), KAIROS_APP_URL
// (optional; production by default), KAIROS_CRON_SECRET.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { b64url, importVapid, type VapidKey } from '../_shared/webpush.ts';
import { appUrlFrom, type DeviceRow, type SendDeps, sendToOwner, testNotification } from './send.ts';

const POST_TIMEOUT_MS = 10_000;

let vapid: Promise<VapidKey> | null = null;
function vapidKey(): Promise<VapidKey> {
  vapid ??= (async () => {
    const jwk = Deno.env.get('VAPID_PRIVATE_JWK');
    const subject = Deno.env.get('VAPID_SUBJECT');
    if (!jwk || !subject) throw new Error('VAPID_PRIVATE_JWK and VAPID_SUBJECT are not set');
    return await importVapid(jwk, subject);
  })();
  vapid.catch(() => {
    vapid = null;
  });
  return vapid;
}

export function deps(db: SupabaseClient): SendDeps {
  const must = async (p: PromiseLike<{ error: { message: string } | null }>, what: string) => {
    const { error } = await p;
    if (error) console.error(`send-reminders: ${what}`, error.message);
  };
  return {
    async devices(owner) {
      const { data, error } = await db.from('push_subscriptions').select('id,label,endpoint,p256dh,auth').eq('owner_id', owner);
      if (error) throw new Error(`read devices: ${error.message}`);
      return (data ?? []) as DeviceRow[];
    },
    key: vapidKey,
    async post(request) {
      const response = await fetch(request.endpoint, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status;
    },
    succeeded: (id) => must(db.rpc('push_subscription_result', { p_id: id, p_ok: true }), 'record success'),
    failed: (id) => must(db.rpc('push_subscription_result', { p_id: id, p_ok: false }), 'record failure'),
    remove: (id) => must(db.from('push_subscriptions').delete().eq('id', id), 'remove gone device'),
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

  const body = (await req.json().catch(() => ({}))) as { publicKey?: unknown; test?: unknown; sweep?: unknown };

  if (req.headers.get('x-kairos-cron') !== null) return json({ error: 'sweep is not available yet' }, 400);

  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  let key: VapidKey;
  try {
    key = await vapidKey();
  } catch {
    return json({ error: 'reminders are not configured on the server (VAPID keys missing)' }, 503);
  }

  if (body.publicKey === true) return json({ publicKey: b64url(key.publicRaw) });

  if (body.test === true) {
    const n = testNotification(appUrlFrom(Deno.env.get('KAIROS_APP_URL')));
    const devices = await sendToOwner(deps(db), owner, n, { ttl: 300, urgency: 'high', topic: 'kairos-test' });
    return json({ devices });
  }

  return json({ error: 'nothing to do' }, 400);
});
