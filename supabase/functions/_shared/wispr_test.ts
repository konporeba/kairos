import assert from 'node:assert/strict';

import meetingFixture from '../meeting-notes/fixtures/get_meeting.json' with { type: 'json' };
import participantsFixture from '../meeting-notes/fixtures/participants.json' with { type: 'json' };
import searchFixture from '../meeting-notes/fixtures/search_meetings.json' with { type: 'json' };
import { ProviderError } from './jev.ts';
import {
  authorizeUrl,
  connectWispr,
  discover,
  exchangeCode,
  mcpSession,
  pkceChallenge,
  readRpcReply,
  register,
  type Tokens,
  WisprAuthExpired,
  type WisprClientRecord,
  WisprNotConnected,
  type WisprStore,
} from './wispr.ts';

const MCP = 'https://api.wispr.test/connect/mcp';

type Call = { method: string; url: string; body: string; headers: Headers };
type Route = (call: Call) => Response | null;

function fakeFetch(routes: Route[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: init?.body ? String(init.body) : '',
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    for (const route of routes) {
      const res = route(call);
      if (res) return res;
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch: fn as typeof fetch, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const CLIENT: WisprClientRecord = {
  client_id: 'client-1',
  client_secret: null,
  token_auth_method: 'none',
  redirect_uri: 'https://db.test/functions/v1/wispr-auth',
  authorization_endpoint: 'https://auth.wispr.test/authorize',
  token_endpoint: 'https://auth.wispr.test/token',
  resource: MCP,
  scope: null,
};

/** An MCP server answering initialize, the notification and tools/call with `toolReply`. */
function mcpRoute(toolReply: (name: string, args: Record<string, unknown>) => unknown, opts: { refuse?: (token: string) => boolean } = {}): Route {
  return (call) => {
    if (call.url !== MCP || call.method !== 'POST') return null;
    const token = call.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
    if (opts.refuse?.(token)) return new Response('', { status: 401 });
    const msg = JSON.parse(call.body);
    if (msg.method === 'initialize') return json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18' } }, 200, { 'Mcp-Session-Id': 's-1' });
    if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (msg.method === 'tools/call') {
      const value = toolReply(msg.params.name, msg.params.arguments);
      return json({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } });
    }
    return json({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } });
  };
}

function tokenRoute(reply: (params: URLSearchParams) => Response): Route {
  return (call) => (call.url === CLIENT.token_endpoint ? reply(new URLSearchParams(call.body)) : null);
}

type Stored = { access_token: string; refresh_token: string | null; expires_at: string | null };

function memoryStore(tokens: Stored | null, log: string[] = []): WisprStore & { tokens: Stored | null; expired: string | null; refused?: string | null } {
  const store = {
    tokens,
    expired: null as string | null,
    refused: null as string | null | undefined,
    async get() {
      return { client: CLIENT, tokens: store.tokens };
    },
    async saveTokens(_owner: string, t: Tokens) {
      log.push(`save ${t.accessToken}/${t.refreshToken}`);
      store.tokens = { access_token: t.accessToken, refresh_token: t.refreshToken, expires_at: t.expiresAt };
    },
    async markExpired(_owner: string, error: string, refused?: string | null) {
      log.push(`expired ${error}`);
      store.expired = error;
      store.refused = refused;
    },
  };
  return store;
}

const NOW = new Date('2026-12-20T10:00:00Z');
const inMinutes = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();

Deno.test('discover follows protected-resource metadata to the authorization server', async () => {
  const { fetch } = fakeFetch([
    (c) => (c.url === 'https://api.wispr.test/.well-known/oauth-protected-resource/connect/mcp'
      ? json({ resource: MCP, authorization_servers: ['https://auth.wispr.test'], scopes_supported: ['meetings:read'] })
      : null),
    (c) => (c.url === 'https://auth.wispr.test/.well-known/oauth-authorization-server'
      ? json({ authorization_endpoint: 'https://auth.wispr.test/authorize', token_endpoint: 'https://auth.wispr.test/token', registration_endpoint: 'https://auth.wispr.test/register' })
      : null),
  ]);
  const server = await discover(fetch, MCP);
  assert.deepEqual(server, {
    authorizationEndpoint: 'https://auth.wispr.test/authorize',
    tokenEndpoint: 'https://auth.wispr.test/token',
    registrationEndpoint: 'https://auth.wispr.test/register',
    resource: MCP,
    scope: 'meetings:read',
  });
});

Deno.test('discover fails clearly when no metadata is found', async () => {
  const { fetch } = fakeFetch([]);
  await assert.rejects(discover(fetch, MCP), ProviderError);
});

Deno.test('register asks for a public client with the callback as redirect', async () => {
  const { fetch, calls } = fakeFetch([(c) => (c.url.endsWith('/register') ? json({ client_id: 'abc' }, 201) : null)]);
  const client = await register(fetch, {
    authorizationEndpoint: CLIENT.authorization_endpoint,
    tokenEndpoint: CLIENT.token_endpoint,
    registrationEndpoint: 'https://auth.wispr.test/register',
    resource: MCP,
    scope: null,
  }, CLIENT.redirect_uri);
  assert.equal(client.client_id, 'abc');
  assert.equal(client.token_auth_method, 'none');
  const sent = JSON.parse(calls[0].body);
  assert.deepEqual(sent.redirect_uris, [CLIENT.redirect_uri]);
  assert.equal(sent.token_endpoint_auth_method, 'none');
});

Deno.test('the sign-in URL carries PKCE S256, state and the MCP resource', async () => {
  // Expected value computed independently: printf %s <verifier> | openssl dgst -sha256 -binary | base64url.
  assert.equal(await pkceChallenge('dBjftJeZ4CVP-mJ92K5LHxGHnSHpv4cWJ5yPG_CbCJU'), 'RSCgDS6YEDB_ZHHNjYWvQ4tRbDZc7kTHqfWfX8CmIzI');
  const url = new URL(authorizeUrl(CLIENT, 'st', 'ch'));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), 'ch');
  assert.equal(url.searchParams.get('state'), 'st');
  assert.equal(url.searchParams.get('resource'), MCP);
  assert.equal(url.searchParams.get('redirect_uri'), CLIENT.redirect_uri);
});

Deno.test('exchangeCode sends the verifier and resource and computes expiry', async () => {
  let sent: URLSearchParams | null = null;
  const { fetch } = fakeFetch([tokenRoute((p) => {
    sent = p;
    return json({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600 });
  })]);
  const tokens = await exchangeCode(fetch, CLIENT, 'code-1', 'verifier-1', NOW);
  assert.deepEqual(tokens, { accessToken: 'a1', refreshToken: 'r1', expiresAt: inMinutes(60) });
  assert.equal(sent!.get('code_verifier'), 'verifier-1');
  assert.equal(sent!.get('resource'), MCP);
  assert.equal(sent!.get('grant_type'), 'authorization_code');
});

Deno.test('a token about to expire is refreshed and the rotated token saved before any MCP call', async () => {
  const log: string[] = [];
  const store = memoryStore({ access_token: 'old', refresh_token: 'r-old', expires_at: inMinutes(1) }, log);
  const { fetch, calls } = fakeFetch([
    tokenRoute((p) => {
      log.push(`refresh ${p.get('refresh_token')}`);
      return json({ access_token: 'new', refresh_token: 'r-new', expires_in: 3600 });
    }),
    mcpRoute(() => ({ meetings: [] })),
  ]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP, now: () => NOW }, 'owner');
  await wispr.searchMeetings({ since: NOW.toISOString() });
  assert.deepEqual(log, ['refresh r-old', 'save new/r-new']);
  const mcpCalls = calls.filter((c) => c.url === MCP);
  assert.ok(mcpCalls.every((c) => c.headers.get('Authorization') === 'Bearer new'));
  assert.equal(mcpCalls.at(-1)!.headers.get('Mcp-Session-Id'), 's-1');
});

Deno.test('a refresh without a new refresh token keeps the old one', async () => {
  const store = memoryStore({ access_token: 'old', refresh_token: 'r-keep', expires_at: inMinutes(1) });
  const { fetch } = fakeFetch([tokenRoute(() => json({ access_token: 'new', expires_in: 60 })), mcpRoute(() => [])]);
  await connectWispr({ fetch, store, mcpUrl: MCP, now: () => NOW }, 'owner');
  assert.equal(store.tokens?.refresh_token, 'r-keep');
});

Deno.test('a refused refresh marks the connection expired', async () => {
  const store = memoryStore({ access_token: 'old', refresh_token: 'r-old', expires_at: inMinutes(1) });
  const { fetch } = fakeFetch([tokenRoute(() => json({ error: 'invalid_grant' }, 400))]);
  await assert.rejects(connectWispr({ fetch, store, mcpUrl: MCP, now: () => NOW }, 'owner'), WisprAuthExpired);
  assert.equal(store.expired, 'invalid_grant');
  assert.equal(store.refused, 'r-old', 'only while the refused token is still the stored one (review F5)');
});

Deno.test('a refused refresh uses tokens another run already rotated', async () => {
  const store = memoryStore({ access_token: 'old', refresh_token: 'r-old', expires_at: inMinutes(1) });
  const { fetch } = fakeFetch([
    tokenRoute(() => {
      // Another run won the race and stored its rotation.
      store.tokens = { access_token: 'theirs', refresh_token: 'r-theirs', expires_at: inMinutes(60) };
      return json({ error: 'invalid_grant' }, 400);
    }),
    mcpRoute(() => []),
  ]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP, now: () => NOW }, 'owner');
  await wispr.searchMeetings({ since: NOW.toISOString() });
  assert.equal(store.expired, null);
});

Deno.test('a refused access token is refreshed once and the call retried', async () => {
  const store = memoryStore({ access_token: 'stale', refresh_token: 'r1', expires_at: inMinutes(60) });
  const { fetch } = fakeFetch([
    tokenRoute(() => json({ access_token: 'fresh', refresh_token: 'r2', expires_in: 3600 })),
    mcpRoute(() => ({ meetings: [{ id: 'm1', title: 'Sync', end_time: '2026-12-20T09:00:00Z' }] }), { refuse: (t) => t === 'stale' }),
  ]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP, now: () => NOW }, 'owner');
  const { meetings } = await wispr.searchMeetings({ since: NOW.toISOString() });
  assert.equal(meetings[0].id, 'm1');
  assert.equal(store.tokens?.access_token, 'fresh');
});

Deno.test('a token refused again after refresh marks the connection expired', async () => {
  const store = memoryStore({ access_token: 'stale', refresh_token: 'r1', expires_at: inMinutes(60) });
  const { fetch } = fakeFetch([
    tokenRoute(() => json({ access_token: 'also-bad', refresh_token: 'r2', expires_in: 3600 })),
    mcpRoute(() => [], { refuse: () => true }),
  ]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP, now: () => NOW }, 'owner');
  await assert.rejects(wispr.searchMeetings({ since: NOW.toISOString() }), WisprAuthExpired);
  assert.ok(store.expired);
});

Deno.test('no stored sign-in means not connected', async () => {
  const { fetch } = fakeFetch([]);
  await assert.rejects(connectWispr({ fetch, store: memoryStore(null), mcpUrl: MCP }, 'owner'), WisprNotConnected);
});

const FIXTURES: Record<string, unknown> = { search_meetings: searchFixture, get_meeting: meetingFixture, participants: participantsFixture };
const fixture = (name: string) => structuredClone(FIXTURES[name]);

Deno.test('searchMeetings asks for meetings by start and maps the live reply shape', async () => {
  const store = memoryStore({ access_token: 'a', refresh_token: 'r', expires_at: null });
  let args: Record<string, unknown> = {};
  const { fetch } = fakeFetch([mcpRoute((name, a) => {
    assert.equal(name, 'search_meetings');
    args = a;
    return fixture('search_meetings');
  })]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP }, 'owner');
  const page = await wispr.searchMeetings({ since: '2026-12-18T00:00:00Z' });
  assert.deepEqual(args, { since: '2026-12-18T00:00:00Z', sort: 'start', limit: 50 });
  assert.equal(page.nextCursor, undefined);
  assert.deepEqual(page.meetings[0], {
    id: '0b8f2c1e-5d4a-4a7e-9a61-3f2d9c7b1a01',
    title: 'Weekly sync: pilot planning',
    startedAt: '2026-12-18T09:00:00.000000Z',
    endedAt: '2026-12-18T09:45:00.000000Z',
    shareLink: 'https://app.wisprflow.ai/notes/0b8f2c1e-5d4a-4a7e-9a61-3f2d9c7b1a01',
    finalized: true,
    modifiedAt: '2026-12-18T09:58:12.000000Z',
    shared: false,
  });
  assert.equal(page.meetings[1].finalized, false);
});

Deno.test('searchMeetings follows next_cursor only while has_more is true', async () => {
  const store = memoryStore({ access_token: 'a', refresh_token: 'r', expires_at: null });
  const { fetch } = fakeFetch([mcpRoute(() => ({ meetings: [{ id: 'm1', shared: true }, { title: 'no id' }], has_more: true, next_cursor: 'c2' }))]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP }, 'owner');
  const page = await wispr.searchMeetings({ since: '2026-12-18T00:00:00Z', cursor: 'c1' });
  assert.equal(page.nextCursor, 'c2');
  assert.equal(page.meetings.length, 1, 'a meeting without an id is dropped');
  assert.equal(page.meetings[0].shared, true);
});

Deno.test('getMeeting and participants map the live reply shapes', async () => {
  const store = memoryStore({ access_token: 'a', refresh_token: 'r', expires_at: null });
  const calls: [string, Record<string, unknown>][] = [];
  const { fetch } = fakeFetch([mcpRoute((name, a) => {
    calls.push([name, a]);
    return fixture(name === 'get_meeting' ? 'get_meeting' : 'participants');
  })]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP }, 'owner');
  const meeting = await wispr.getMeeting('0b8f2c1e-5d4a-4a7e-9a61-3f2d9c7b1a01');
  assert.match(meeting.summary, /### Next Steps\n- I'll send the agenda/);
  assert.equal(meeting.notes, '');
  assert.deepEqual(meeting.todos, []);
  assert.equal(meeting.finalized, true);
  assert.deepEqual(meeting.attendees, []);
  assert.deepEqual(await wispr.participants('0b8f2c1e-5d4a-4a7e-9a61-3f2d9c7b1a01'), {
    people: [
      { name: 'Owner', relationship: 'self' },
      { name: 'Tom Nowak', relationship: 'unknown' },
      { name: 'Anna', relationship: 'unknown' },
    ],
    selfName: 'Owner Example',
  });
  assert.deepEqual(calls.map(([n, a]) => [n, a.meeting_id]), [
    ['get_meeting', '0b8f2c1e-5d4a-4a7e-9a61-3f2d9c7b1a01'],
    ['get_meeting_participants_enriched', '0b8f2c1e-5d4a-4a7e-9a61-3f2d9c7b1a01'],
  ]);
});

Deno.test('to-dos are read whether given as text or objects', async () => {
  const store = memoryStore({ access_token: 'a', refresh_token: 'r', expires_at: null });
  const { fetch } = fakeFetch([mcpRoute(() => ({ id: 'm1', summary: '', todos: ['Send agenda', { text: 'Book room' }, { done: true }, ''] }))]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP }, 'owner');
  assert.deepEqual((await wispr.getMeeting('m1')).todos, ['Send agenda', 'Book room']);
});

Deno.test('write tools are refused before anything is sent', async () => {
  const { fetch, calls } = fakeFetch([mcpRoute(() => ({}))]);
  const session = mcpSession(fetch, MCP, 'a');
  await assert.rejects(session.callTool('edit_meeting_notes', { meeting_id: 'm1', old_text: 'a', new_text: 'b' }), ProviderError);
  await assert.rejects(session.callTool('add_to_meeting_notes', { text: 'x' }), ProviderError);
  assert.equal(calls.length, 0);
});

Deno.test('replies sent as server-sent events are read', async () => {
  const body = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"ok":true}}\n\n';
  const reply = await readRpcReply(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }), 3);
  assert.deepEqual(reply.result, { ok: true });
});

Deno.test('a tool error becomes a provider error', async () => {
  const store = memoryStore({ access_token: 'a', refresh_token: 'r', expires_at: null });
  const { fetch } = fakeFetch([(c) => {
    if (c.url !== MCP) return null;
    const msg = JSON.parse(c.body);
    if (msg.method === 'tools/call') return json({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'rate limited' }] } });
    return msg.id ? json({ jsonrpc: '2.0', id: msg.id, result: {} }) : new Response(null, { status: 202 });
  }]);
  const wispr = await connectWispr({ fetch, store, mcpUrl: MCP }, 'owner');
  await assert.rejects(wispr.getMeeting('m1'), ProviderError);
});
