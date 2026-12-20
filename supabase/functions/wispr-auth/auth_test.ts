import assert from 'node:assert/strict';

import type { Tokens, WisprClientRecord } from '../_shared/wispr.ts';
import { type AuthDeps, type AuthStore, BadOrigin, finishSignIn, originsFrom, startSignIn } from './auth.ts';

const MCP = 'https://api.wispr.test/connect/mcp';
const REDIRECT = 'https://db.test/functions/v1/wispr-auth';
const APP = 'https://kairos.test';

const CLIENT: WisprClientRecord = {
  client_id: 'client-1',
  client_secret: null,
  token_auth_method: 'none',
  redirect_uri: REDIRECT,
  authorization_endpoint: 'https://auth.wispr.test/authorize',
  token_endpoint: 'https://auth.wispr.test/token',
  resource: MCP,
  scope: null,
};

type State = { owner_id: string; code_verifier: string; return_origin: string };

function memoryStore(client: WisprClientRecord | null = null) {
  const states = new Map<string, State>();
  const store = {
    client,
    states,
    saved: null as Tokens | null,
    registered: 0,
    async getClient() {
      return store.client;
    },
    async saveClient(_o: string, c: WisprClientRecord) {
      store.registered++;
      store.client = c;
    },
    async putState(state: string, owner: string, verifier: string, origin: string) {
      states.set(state, { owner_id: owner, code_verifier: verifier, return_origin: origin });
    },
    async takeState(state: string) {
      const s = states.get(state) ?? null;
      states.delete(state);
      return s;
    },
    async saveTokens(_o: string, t: Tokens) {
      store.saved = t;
    },
    async disconnect() {},
  };
  return store satisfies AuthStore;
}

function fakeFetch(tokenReply: () => Response = () => Response.json({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600 })) {
  const urls: string[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === 'https://api.wispr.test/.well-known/oauth-protected-resource/connect/mcp') {
      return Response.json({ resource: MCP, authorization_servers: ['https://auth.wispr.test'] });
    }
    if (url === 'https://auth.wispr.test/.well-known/oauth-authorization-server') {
      return Response.json({ authorization_endpoint: CLIENT.authorization_endpoint, token_endpoint: CLIENT.token_endpoint, registration_endpoint: 'https://auth.wispr.test/register' });
    }
    if (url === 'https://auth.wispr.test/register') return Response.json({ client_id: 'registered' }, { status: 201 });
    if (url === CLIENT.token_endpoint) return tokenReply();
    return new Response('nope', { status: 404 });
  };
  return { fetch: fn as typeof fetch, urls };
}

function deps(store: AuthStore, f = fakeFetch()): AuthDeps {
  return { fetch: f.fetch, store, mcpUrl: MCP, redirectUri: REDIRECT, appOrigins: [APP, 'http://localhost:8081'] };
}

Deno.test('originsFrom keeps bare http(s) origins only', () => {
  assert.deepEqual(originsFrom(' https://kairos.test/ , http://localhost:8081,javascript:alert(1),https://x.test/path'), ['https://kairos.test', 'http://localhost:8081']);
  assert.deepEqual(originsFrom(undefined), []);
});

Deno.test('start registers Kairos once and returns a PKCE sign-in URL', async () => {
  const store = memoryStore();
  const url = new URL(await startSignIn(deps(store), 'owner-1', APP));
  assert.equal(store.registered, 1);
  assert.equal(url.origin + url.pathname, CLIENT.authorization_endpoint);
  assert.equal(url.searchParams.get('client_id'), 'registered');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const state = url.searchParams.get('state')!;
  assert.equal(store.states.get(state)?.return_origin, APP);

  await startSignIn(deps(store), 'owner-1', APP);
  assert.equal(store.registered, 1, 'a registered client is reused');
});

Deno.test('start re-registers when the callback URL changed', async () => {
  const store = memoryStore({ ...CLIENT, redirect_uri: 'https://old.test/cb' });
  await startSignIn(deps(store), 'owner-1', APP);
  assert.equal(store.registered, 1);
  assert.equal(store.client?.redirect_uri, REDIRECT);
});

Deno.test('start refuses an origin that is not the app', async () => {
  await assert.rejects(startSignIn(deps(memoryStore(CLIENT)), 'owner-1', 'https://evil.test'), BadOrigin);
  await assert.rejects(startSignIn(deps(memoryStore(CLIENT)), 'owner-1', undefined), BadOrigin);
});

Deno.test('finish exchanges the code with the stored verifier and returns to the app', async () => {
  const store = memoryStore(CLIENT);
  await store.putState('st', 'owner-1', 'ver', APP);
  const result = await finishSignIn(deps(store), new URLSearchParams({ code: 'c', state: 'st' }));
  assert.deepEqual(result, { redirect: `${APP}/account?wispr=connected` });
  assert.equal(store.saved?.accessToken, 'a1');
});

Deno.test('a state works once', async () => {
  const store = memoryStore(CLIENT);
  await store.putState('st', 'owner-1', 'ver', APP);
  await finishSignIn(deps(store), new URLSearchParams({ code: 'c', state: 'st' }));
  const again = await finishSignIn(deps(store), new URLSearchParams({ code: 'c', state: 'st' }));
  assert.ok('status' in again && again.status === 400);
});

Deno.test('an unknown or tampered state gets an error page, never a redirect', async () => {
  const result = await finishSignIn(deps(memoryStore(CLIENT)), new URLSearchParams({ code: 'c', state: 'forged' }));
  assert.ok('status' in result && result.status === 400);
  const none = await finishSignIn(deps(memoryStore(CLIENT)), new URLSearchParams({ code: 'c' }));
  assert.ok('status' in none);
});

Deno.test('a stored origin no longer allowed is not redirected to', async () => {
  const store = memoryStore(CLIENT);
  await store.putState('st', 'owner-1', 'ver', 'https://removed.test');
  const result = await finishSignIn(deps(store), new URLSearchParams({ code: 'c', state: 'st' }));
  assert.ok('status' in result);
});

Deno.test('a denied sign-in or failed exchange returns to the app as failed', async () => {
  const store = memoryStore(CLIENT);
  await store.putState('st1', 'owner-1', 'ver', APP);
  assert.deepEqual(
    await finishSignIn(deps(store), new URLSearchParams({ error: 'access_denied', state: 'st1' })),
    { redirect: `${APP}/account?wispr=failed` },
  );
  await store.putState('st2', 'owner-1', 'ver', APP);
  const failing = fakeFetch(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  assert.deepEqual(
    await finishSignIn(deps(store, failing), new URLSearchParams({ code: 'c', state: 'st2' })),
    { redirect: `${APP}/account?wispr=failed` },
  );
  assert.equal(store.saved, null);
});
