// wispr-auth (S-12): the owner's Wispr Flow sign-in.
//   POST { action: 'start', returnOrigin } with the owner's JWT → { authorizeUrl }
//   POST { action: 'disconnect' } with the owner's JWT → { ok: true }
//   GET ?code&state (Wispr's redirect, no JWT) → 302 back to the app's /account?wispr=…
// verify_jwt is off for this function (supabase/config.jsonc): Wispr's redirect carries no
// JWT; the single-use state proves the sign-in was started by the owner. Tokens are never
// returned or logged.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { ProviderError } from '../_shared/jev.ts';
import { DEFAULT_WISPR_MCP_URL, type WisprClientRecord } from '../_shared/wispr.ts';
import { type AuthDeps, type AuthStore, BadOrigin, finishSignIn, originsFrom, startSignIn } from './auth.ts';

function dbStore(db: SupabaseClient): AuthStore {
  const call = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  };
  return {
    async getClient(owner) {
      const data = (await call('wispr_get', { p_owner: owner })) as { client: WisprClientRecord | null } | null;
      return data?.client ?? null;
    },
    saveClient: async (owner, client) => void (await call('wispr_save_client', { p_owner: owner, p_client: client })),
    putState: async (state, owner, verifier, origin) =>
      void (await call('wispr_put_state', { p_state: state, p_owner: owner, p_verifier: verifier, p_return_origin: origin })),
    takeState: async (state) => (await call('wispr_take_state', { p_state: state })) as never,
    saveTokens: async (owner, t) =>
      void (await call('wispr_save_tokens', { p_owner: owner, p_access: t.accessToken, p_refresh: t.refreshToken, p_expires_at: t.expiresAt, p_connect: true })),
    disconnect: async (owner) => void (await call('wispr_disconnect', { p_owner: owner })),
  };
}

function deps(db: SupabaseClient): AuthDeps {
  return {
    fetch,
    store: dbStore(db),
    mcpUrl: Deno.env.get('WISPR_MCP_URL') || DEFAULT_WISPR_MCP_URL,
    // Locally SUPABASE_URL is the container's address; WISPR_REDIRECT_URI gives the browser-facing one.
    redirectUri: Deno.env.get('WISPR_REDIRECT_URI') || `${Deno.env.get('SUPABASE_URL')}/functions/v1/wispr-auth`,
    appOrigins: originsFrom(Deno.env.get('KAIROS_APP_ORIGINS')),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }

  if (req.method === 'GET') {
    const result = await finishSignIn(deps(db), new URL(req.url).searchParams);
    if ('redirect' in result) return new Response(null, { status: 302, headers: { Location: result.redirect } });
    return new Response(result.text, { status: result.status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  if (req.method !== 'POST') return json({ error: 'GET or POST only' }, 405);
  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  const body = (await req.json().catch(() => null)) as { action?: unknown; returnOrigin?: unknown } | null;
  try {
    if (body?.action === 'start') return json({ authorizeUrl: await startSignIn(deps(db), owner, body.returnOrigin) });
    if (body?.action === 'disconnect') {
      await deps(db).store.disconnect(owner);
      return json({ ok: true });
    }
    return json({ error: 'unknown action' }, 400);
  } catch (error) {
    if (error instanceof BadOrigin) return json({ error: error.message }, 400);
    const message = error instanceof ProviderError ? `wispr: ${error.message}` : 'Wispr sign-in failed';
    console.error('wispr-auth:', message);
    return json({ error: message }, 503);
  }
});
