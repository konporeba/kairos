// send-reminders: every notification Kairos sends goes through here (S-10). Callers:
// * the owner's device, with the owner's JWT:
//   - POST { publicKey: true } → { publicKey }: the VAPID public key the device subscribes with
//     (derived from the VAPID_PRIVATE_JWK secret, so no build-time setting is needed);
//   - POST { test: true } → sends "Kairos test" to all the owner's devices, { devices: [...] }.
// * the reminders job (pg_cron, every minute when something is due): POST { sweep: true } with
//   the x-kairos-cron header (also the weekly-summary job, S-27). Delivers every claimed
//   reminder, follow-up (S-11), wrap-up nudge (S-22) and weekly summary (S-27) (see send.ts
//   sweepReminders).
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
// Secrets: VAPID_PRIVATE_JWK (P-256 private JWK), VAPID_SUBJECT (mailto:…), KAIROS_APP_URL
// (optional; production by default), KAIROS_CRON_SECRET.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, CORS, json, ownerOf, sameSecret, today } from '../_shared/http.ts';
import { b64url, importVapid, refusalReason, type VapidKey } from '../_shared/webpush.ts';
import { appUrlFrom, type Claim, type DeviceRow, type HabitState, type ReminderTask, type SendDeps, sendToOwner, type SweepDeps, sweepReminders, testNotification } from './send.ts';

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
      if (response.ok) {
        await response.body?.cancel();
        return { status: response.status };
      }
      const text = await response.text().catch(() => '');
      return { status: response.status, reason: refusalReason(text) };
    },
    succeeded: (id) => must(db.rpc('push_subscription_result', { p_id: id, p_ok: true }), 'record success'),
    failed: (id) => must(db.rpc('push_subscription_result', { p_id: id, p_ok: false }), 'record failure'),
    remove: (id) => must(db.from('push_subscriptions').delete().eq('id', id), 'remove gone device'),
  };
}

function sweepDeps(db: SupabaseClient): SweepDeps {
  const zones = new Map<string, string | undefined>();
  return {
    ...deps(db),
    async claimed() {
      const { data, error } = await db.rpc('take_reminder_claims');
      if (error) throw new Error(`take claims: ${error.message}`);
      return (data ?? []) as Claim[];
    },
    async tasks(ids) {
      const { data, error } = await db.from('tasks').select('id,title,due_date,due_time,completed_at,deleted_at,waiting_for,follow_up_on').in('id', ids);
      if (error) throw new Error(`read tasks: ${error.message}`);
      return (data ?? []) as ReminderTask[];
    },
    async wrapUpState(owner, date) {
      const { data, error } = await db.from('day_plans').select('wrapped_at,day_off').eq('owner_id', owner).eq('plan_date', date).maybeSingle();
      if (error) throw new Error(`read day plan: ${error.message}`);
      const row = data as { wrapped_at: string | null; day_off: boolean } | null;
      return { wrapped: !!row?.wrapped_at, dayOff: row?.day_off === true };
    },
    async weeklyReview(owner, weekStart) {
      const { data, error } = await db.from('weekly_reviews').select('finished_at,figures').eq('owner_id', owner).eq('week_start', weekStart).maybeSingle();
      if (error) throw new Error(`read weekly review: ${error.message}`);
      const row = data as { finished_at: string | null; figures: unknown } | null;
      return row ? { finished: !!row.finished_at, figures: row.figures } : null;
    },
    async habitState(habitId, day) {
      const { data, error } = await db.rpc('habit_reminder_state', { p_habit: habitId, p_day: day });
      if (error) throw new Error(`read habit: ${error.message}`);
      return (data ?? null) as HabitState | null;
    },
    async timeZone(owner) {
      if (!zones.has(owner)) {
        const { data } = await db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle();
        zones.set(owner, (data as { time_zone?: string } | null)?.time_zone ?? undefined);
      }
      return zones.get(owner);
    },
    async finish(id, status, detail) {
      const fields = status === 'sent' ? { status, detail, finished_at: new Date().toISOString() } : { detail };
      const { error } = await db.from('reminder_sends').update(fields).eq('id', id);
      if (error) console.error('send-reminders: could not record a send', error.message);
    },
    async logRun(owner, status, detail) {
      const { error } = await db.from('job_runs').insert({ owner_id: owner, job_name: 'reminders', status, detail, started_at: new Date().toISOString() });
      if (error) console.error('send-reminders: could not record the run', error.message);
    },
    async pendingOwners() {
      const { data, error } = await db.from('reminder_sends').select('owner_id').eq('status', 'claimed');
      if (error) return [];
      return [...new Set((data ?? []).map((r) => (r as { owner_id: string }).owner_id))];
    },
    today,
    appUrl: appUrlFrom(Deno.env.get('KAIROS_APP_URL')),
  };
}

// A stray rejection must not kill the worker mid-run.
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('send-reminders: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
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

  const body = (await req.json().catch(() => ({}))) as { publicKey?: unknown; test?: unknown; sweep?: unknown };

  const cronHeader = req.headers.get('x-kairos-cron');
  if (cronHeader !== null) {
    const expected = Deno.env.get('KAIROS_CRON_SECRET');
    if (!expected || !sameSecret(cronHeader, expected)) return json({ error: 'unauthorised' }, 401);
    try {
      return json(await sweepReminders(sweepDeps(db)));
    } catch (error) {
      // Claims stay; the job retries them. The sweep already wrote a failed run per owner.
      console.error('send-reminders: sweep failed', error instanceof Error ? error.message : error);
      return json({ error: 'sweep failed' }, 500);
    }
  }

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
