// Wispr Flow (S-12): OAuth against Wispr's authorization server and calls to its hosted,
// read-only MCP server, where Notetaker meetings live. Wispr offers no API key: the owner signs
// in once in the browser (wispr-auth), and the stored tokens are refreshed here.
//
// OAuth follows the MCP authorization spec: protected-resource metadata (RFC 9728) names the
// authorization server, whose metadata (RFC 8414 / OpenID discovery) gives the endpoints;
// Kairos registers itself (RFC 7591), signs in with PKCE (S256) and names the MCP server as
// the token's resource (RFC 8707). MCP calls are JSON-RPC over Streamable HTTP.
//
// Tool names, arguments and reply shapes were confirmed against the live server on 2026-12-20
// (context/changes/meeting-action-items/wispr-contract.md). The server also offers write tools
// (edit notes, folders, memory); Kairos never acts outside the app, so only READ_TOOLS may be
// called.
import { ProviderError } from './jev.ts';

export const DEFAULT_WISPR_MCP_URL = 'https://api.wisprflow.ai/connect/mcp';
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/** Refresh when the access token expires within this window. */
const REFRESH_EARLY_MS = 2 * 60 * 1000;
const TIMEOUT_MS = 15_000;

type Fetch = typeof fetch;

/** The stored sign-in no longer works: the owner must reconnect. */
export class WisprAuthExpired extends Error {}

/** No stored sign-in for this owner. */
export class WisprNotConnected extends Error {}

// --- Discovery and registration ----------------------------------------------------------

export type AuthServer = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  resource: string;
  scope: string | null;
};

/** The registered client as stored in integrations.wispr_clients. */
export type WisprClientRecord = {
  client_id: string;
  client_secret: string | null;
  token_auth_method: string;
  redirect_uri: string;
  authorization_endpoint: string;
  token_endpoint: string;
  resource: string;
  scope: string | null;
};

export type Tokens = { accessToken: string; refreshToken: string | null; expiresAt: string | null };

async function getJson(fetchFn: Fetch, url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const body = await res.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Well-known URLs to try for a URL with a path: path-aware first, then the origin's. */
function wellKnown(url: string, suffix: string): string[] {
  const u = new URL(url);
  const path = u.pathname.replace(/\/$/, '');
  const urls = path ? [`${u.origin}/.well-known/${suffix}${path}`] : [];
  urls.push(`${u.origin}/.well-known/${suffix}`);
  return urls;
}

/** Finds the authorization server for the MCP server at `mcpUrl`. */
export async function discover(fetchFn: Fetch, mcpUrl: string): Promise<AuthServer> {
  let resourceMeta: Record<string, unknown> | null = null;
  for (const url of wellKnown(mcpUrl, 'oauth-protected-resource')) {
    resourceMeta = await getJson(fetchFn, url);
    if (resourceMeta) break;
  }
  const servers = resourceMeta?.authorization_servers;
  const issuer = Array.isArray(servers) && typeof servers[0] === 'string' ? servers[0] : new URL(mcpUrl).origin;
  const resource = typeof resourceMeta?.resource === 'string' ? resourceMeta.resource : mcpUrl;

  const candidates = [
    ...wellKnown(issuer, 'oauth-authorization-server'),
    `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
    ...wellKnown(issuer, 'openid-configuration'),
  ];
  let meta: Record<string, unknown> | null = null;
  for (const url of [...new Set(candidates)]) {
    meta = await getJson(fetchFn, url);
    if (meta && typeof meta.authorization_endpoint === 'string' && typeof meta.token_endpoint === 'string') break;
    meta = null;
  }
  if (!meta) throw new ProviderError('wispr', 'no OAuth metadata for the Wispr MCP server');

  const scopes = resourceMeta?.scopes_supported ?? meta.scopes_supported;
  return {
    authorizationEndpoint: meta.authorization_endpoint as string,
    tokenEndpoint: meta.token_endpoint as string,
    registrationEndpoint: typeof meta.registration_endpoint === 'string' ? meta.registration_endpoint : null,
    resource,
    scope: Array.isArray(scopes) && scopes.length > 0 ? scopes.filter((s) => typeof s === 'string').join(' ') : null,
  };
}

/** Registers Kairos as a public client (Dynamic Client Registration). */
export async function register(fetchFn: Fetch, server: AuthServer, redirectUri: string): Promise<WisprClientRecord> {
  if (!server.registrationEndpoint) throw new ProviderError('wispr', 'Wispr offers no client registration');
  const res = await fetchFn(server.registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Kairos',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(server.scope ? { scope: server.scope } : {}),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || typeof body.client_id !== 'string') {
    throw new ProviderError('wispr', `client registration failed (${res.status})`, res.status);
  }
  return {
    client_id: body.client_id,
    client_secret: typeof body.client_secret === 'string' ? body.client_secret : null,
    token_auth_method: typeof body.token_endpoint_auth_method === 'string' ? body.token_endpoint_auth_method : 'none',
    redirect_uri: redirectUri,
    authorization_endpoint: server.authorizationEndpoint,
    token_endpoint: server.tokenEndpoint,
    resource: server.resource,
    scope: server.scope,
  };
}

// --- PKCE and the sign-in URL ------------------------------------------------------------

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A random URL-safe string (32 bytes of entropy). */
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function authorizeUrl(client: WisprClientRecord, state: string, challenge: string): string {
  const url = new URL(client.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', client.client_id);
  url.searchParams.set('redirect_uri', client.redirect_uri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', client.resource);
  if (client.scope) url.searchParams.set('scope', client.scope);
  return url.toString();
}

// --- Token endpoint ----------------------------------------------------------------------

async function tokenRequest(fetchFn: Fetch, client: WisprClientRecord, params: Record<string, string>, now: Date): Promise<Tokens & { refreshReturned: boolean }> {
  const body = new URLSearchParams({ ...params, client_id: client.client_id, resource: client.resource });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (client.client_secret) {
    if (client.token_auth_method === 'client_secret_basic') {
      headers.Authorization = `Basic ${btoa(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`)}`;
    } else {
      body.set('client_secret', client.client_secret);
    }
  }
  let res: Response;
  try {
    res = await fetchFn(client.token_endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new ProviderError('wispr', `token endpoint unreachable: ${error instanceof Error ? error.message : 'error'}`);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || typeof json.access_token !== 'string') {
    const code = json && typeof json.error === 'string' ? json.error : `HTTP ${res.status}`;
    if (code === 'invalid_grant' || code === 'invalid_client' || code === 'unauthorized_client') throw new WisprAuthExpired(code);
    throw new ProviderError('wispr', `token request failed: ${code}`, res.status);
  }
  const expiresIn = Number(json.expires_in);
  return {
    accessToken: json.access_token,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
    refreshReturned: typeof json.refresh_token === 'string',
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now.getTime() + expiresIn * 1000).toISOString() : null,
  };
}

export async function exchangeCode(fetchFn: Fetch, client: WisprClientRecord, code: string, verifier: string, now = new Date()): Promise<Tokens> {
  const { refreshReturned: _, ...tokens } = await tokenRequest(fetchFn, client, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: client.redirect_uri,
    code_verifier: verifier,
  }, now);
  return tokens;
}

/** New tokens from a refresh token; keeps the old refresh token when none is returned (no rotation). */
export async function refreshTokens(fetchFn: Fetch, client: WisprClientRecord, refreshToken: string, now = new Date()): Promise<Tokens> {
  const { refreshReturned, ...tokens } = await tokenRequest(fetchFn, client, { grant_type: 'refresh_token', refresh_token: refreshToken }, now);
  return refreshReturned ? tokens : { ...tokens, refreshToken };
}

// --- MCP over Streamable HTTP ------------------------------------------------------------

/** The access token was refused (HTTP 401). */
export class McpUnauthorised extends Error {}

type JsonRpcResponse = { id?: number | string; result?: unknown; error?: { code: number; message: string } };

/** The JSON-RPC response with `id` from a JSON or server-sent-events reply. */
export async function readRpcReply(res: Response, id: number): Promise<JsonRpcResponse> {
  const type = res.headers.get('Content-Type') ?? '';
  const text = await res.text();
  if (type.includes('text/event-stream')) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        const message = JSON.parse(data) as JsonRpcResponse;
        if (message.id === id) return message;
      } catch {
        // not JSON: skip
      }
    }
    throw new ProviderError('wispr', 'no reply in the event stream');
  }
  try {
    const message = JSON.parse(text);
    const found = Array.isArray(message) ? message.find((m) => m?.id === id) : message;
    if (found) return found as JsonRpcResponse;
  } catch {
    // fall through
  }
  throw new ProviderError('wispr', 'unreadable MCP reply');
}

/** A tool's result: structured content when given, else the text parsed as JSON, else the text. */
export function toolValue(result: unknown): unknown {
  const r = result as { content?: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean } | null;
  if (!r || typeof r !== 'object') return result;
  const text = (r.content ?? []).filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
  if (r.isError) throw new ProviderError('wispr', `tool failed: ${text.slice(0, 200) || 'error'}`);
  if (r.structuredContent !== undefined) return r.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The only tools Kairos calls: read-only (annotated readOnlyHint by Wispr). */
export const READ_TOOLS: ReadonlySet<string> = new Set(['search_meetings', 'get_meeting', 'get_meeting_participants_enriched']);

/** One MCP session with one access token. Throws McpUnauthorised on 401. */
export function mcpSession(fetchFn: Fetch, url: string, accessToken: string) {
  let nextId = 1;
  let sessionId: string | null = null;
  let ready: Promise<void> | null = null;

  async function post(message: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${accessToken}`,
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    let res: Response;
    try {
      res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      throw new ProviderError('wispr', `MCP server unreachable: ${error instanceof Error ? error.message : 'error'}`);
    }
    if (res.status === 401) {
      await res.body?.cancel();
      throw new McpUnauthorised('access token refused');
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new ProviderError('wispr', `MCP HTTP ${res.status}`, res.status);
    }
    return res;
  }

  async function request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = nextId++;
    const res = await post({ jsonrpc: '2.0', id, method, params });
    sessionId = res.headers.get('Mcp-Session-Id') ?? sessionId;
    const reply = await readRpcReply(res, id);
    if (reply.error) throw new ProviderError('wispr', `MCP error ${reply.error.code}: ${reply.error.message}`);
    return reply.result;
  }

  function initialise(): Promise<void> {
    ready ??= (async () => {
      await request('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'kairos', version: '1.0.0' },
      });
      const res = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      await res.body?.cancel();
    })();
    return ready;
  }

  return {
    async listTools(): Promise<unknown> {
      await initialise();
      return request('tools/list', {});
    },
    async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
      if (!READ_TOOLS.has(name)) throw new ProviderError('wispr', `tool ${name} is not allowed (read-only tools only)`);
      await initialise();
      return toolValue(await request('tools/call', { name, arguments: args }));
    },
  };
}

// --- Typed meetings ----------------------------------------------------------------------

export type WisprMeetingRef = {
  id: string;
  title: string;
  startedAt: string | null;
  endedAt: string | null;
  shareLink: string | null;
  /** Wispr finished its notes; null when the reply does not say. */
  finalized: boolean | null;
  modifiedAt: string | null;
  /** Another person's meeting shared with the owner (their tasks are not the owner's). */
  shared: boolean;
};
export type WisprMeeting = WisprMeetingRef & {
  /** The Flow Summary (markdown); its "Next Steps" section holds the action items. */
  summary: string;
  /** The owner's own notes (markdown). */
  notes: string;
  /** The owner's to-dos on the meeting. */
  todos: string[];
  /** Attendee names from the meeting itself (at most 5; the only list for a shared meeting). */
  attendees: string[];
};
export type WisprParticipant = { name: string; relationship: 'self' | 'colleague' | 'external' | 'unknown' };
/** A meeting's participants, and the owner's own name in Wispr (its `user`), when given. */
export type WisprParticipants = { people: WisprParticipant[]; selfName: string | null };

export type WisprClient = {
  /** Meetings that started at or after `since` (Wispr filters on start), oldest first. */
  searchMeetings(q: { since: string; until?: string; cursor?: string; limit?: number }): Promise<{ meetings: WisprMeetingRef[]; nextCursor?: string }>;
  getMeeting(id: string): Promise<WisprMeeting>;
  /** The owner's own meetings only: Wispr does not list participants of shared ones. */
  participants(id: string): Promise<WisprParticipants>;
  listTools(): Promise<unknown>;
};

export const TOOLS = {
  search: 'search_meetings',
  get: 'get_meeting',
  participants: 'get_meeting_participants_enriched',
} as const;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const pick = (o: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

export function meetingRef(raw: unknown): WisprMeetingRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = str(pick(o, 'id', 'meeting_id', 'meetingId'));
  if (!id) return null;
  return {
    id,
    title: str(pick(o, 'title', 'name')) ?? 'Meeting',
    startedAt: str(pick(o, 'start', 'start_time', 'started_at')),
    endedAt: str(pick(o, 'end', 'end_time', 'ended_at')),
    shareLink: str(pick(o, 'share_link', 'shareLink')),
    finalized: typeof o.finalized === 'boolean' ? o.finalized : null,
    modifiedAt: str(o.modified_at),
    shared: o.shared === true,
  };
}

function textOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const inner = pick(o, 'markdown', 'content', 'text');
    if (typeof inner === 'string') return inner;
  }
  return '';
}

export function meetingOf(raw: unknown, fallbackId: string): WisprMeeting {
  const o = (raw && typeof raw === 'object' ? ((raw as Record<string, unknown>).meeting ?? raw) : {}) as Record<string, unknown>;
  const ref = meetingRef({ id: fallbackId, ...o }) ?? meetingRef({ id: fallbackId })!;
  const todos = Array.isArray(o.todos) ? o.todos.map(textOfTodo).filter((t): t is string => t !== null) : [];
  const attendees = Array.isArray(o.attendees) ? o.attendees.map(attendeeName).filter((t): t is string => t !== null) : [];
  return {
    ...ref,
    summary: textOf(pick(o, 'summary', 'derived_summary')),
    notes: textOf(pick(o, 'content', 'notes')),
    todos,
    attendees,
  };
}

function textOfTodo(t: unknown): string | null {
  if (typeof t === 'string') return str(t);
  if (t && typeof t === 'object') return str(pick(t as Record<string, unknown>, 'text', 'title', 'content'));
  return null;
}

/** An attendee's name (never an email). */
function attendeeName(a: unknown): string | null {
  const name = typeof a === 'string' ? str(a) : a && typeof a === 'object' ? str(pick(a as Record<string, unknown>, 'name', 'display_name')) : null;
  return name && !name.includes('@') ? name : null;
}

const RELATIONSHIPS = new Set(['self', 'colleague', 'external', 'unknown']);

/** The owner's name from a participants reply (`user.name`), or the self participant's. */
export function selfNameOf(raw: unknown, people: WisprParticipant[]): string | null {
  const user = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).user : null;
  const name = user && typeof user === 'object' ? str((user as Record<string, unknown>).name) : null;
  return name ?? people.find((p) => p.relationship === 'self')?.name ?? null;
}

export function participantsOf(raw: unknown): WisprParticipant[] {
  const list = Array.isArray(raw) ? raw : ((raw as Record<string, unknown> | null)?.participants ?? []);
  if (!Array.isArray(list)) return [];
  return list.flatMap((p) => {
    if (!p || typeof p !== 'object') return [];
    const o = p as Record<string, unknown>;
    const name = str(pick(o, 'name', 'display_name'));
    if (!name) return [];
    const rel = o.is_self === true ? 'self' : str(o.relationship);
    return [{ name, relationship: (rel && RELATIONSHIPS.has(rel) ? rel : 'unknown') as WisprParticipant['relationship'] }];
  });
}

// --- A client for one owner ---------------------------------------------------------------

/** Where an owner's connection is stored (wispr_* service-role functions). */
export type WisprStore = {
  get(owner: string): Promise<{ client: WisprClientRecord | null; tokens: { access_token: string; refresh_token: string | null; expires_at: string | null } | null }>;
  saveTokens(owner: string, tokens: Tokens, connect: boolean): Promise<void>;
  /**
   * Marks the connection expired; with `refused` (the refresh token Wispr refused), only while
   * that token is still the stored one, so a concurrent run's fresh tokens win.
   */
  markExpired(owner: string, error: string, refused?: string | null): Promise<void>;
};

type RpcDb = { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }> };

/** The store backed by the database's service-role functions. */
export function rpcStore(db: RpcDb): WisprStore {
  const call = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  };
  return {
    async get(owner) {
      const data = (await call('wispr_get', { p_owner: owner })) as Record<string, unknown> | null;
      return { client: (data?.client as WisprClientRecord) ?? null, tokens: (data?.tokens as never) ?? null };
    },
    async saveTokens(owner, t, connect) {
      await call('wispr_save_tokens', { p_owner: owner, p_access: t.accessToken, p_refresh: t.refreshToken, p_expires_at: t.expiresAt, p_connect: connect });
    },
    async markExpired(owner, error, refused) {
      await call('wispr_mark_expired', { p_owner: owner, p_error: error, p_refused: refused ?? null });
    },
  };
}

export type ConnectDeps = { fetch: Fetch; store: WisprStore; mcpUrl: string; now?: () => Date };

/**
 * A WisprClient for `owner` from the stored sign-in. Refreshes the access token when it is
 * about to expire or is refused, saving rotated tokens before any MCP call. A refused refresh
 * marks the connection expired and throws WisprAuthExpired — unless another run already
 * rotated the token, in which case its tokens are used.
 */
export async function connectWispr(deps: ConnectDeps, owner: string): Promise<WisprClient> {
  const now = deps.now ?? (() => new Date());
  const stored = await deps.store.get(owner);
  if (!stored.client || !stored.tokens) throw new WisprNotConnected('Wispr Flow is not connected');
  const client = stored.client;
  let tokens: Tokens = { accessToken: stored.tokens.access_token, refreshToken: stored.tokens.refresh_token, expiresAt: stored.tokens.expires_at };

  async function refresh(): Promise<void> {
    if (!tokens.refreshToken) {
      await deps.store.markExpired(owner, 'no refresh token');
      throw new WisprAuthExpired('no refresh token');
    }
    try {
      tokens = await refreshTokens(deps.fetch, client, tokens.refreshToken, now());
      await deps.store.saveTokens(owner, tokens, false);
    } catch (error) {
      if (!(error instanceof WisprAuthExpired)) throw error;
      // Another run may have rotated the refresh token since we read it.
      const latest = (await deps.store.get(owner)).tokens;
      if (latest && latest.refresh_token !== tokens.refreshToken) {
        tokens = { accessToken: latest.access_token, refreshToken: latest.refresh_token, expiresAt: latest.expires_at };
        return;
      }
      await deps.store.markExpired(owner, error.message, tokens.refreshToken);
      throw error;
    }
  }

  if (tokens.expiresAt && Date.parse(tokens.expiresAt) - now().getTime() < REFRESH_EARLY_MS) await refresh();

  let session = mcpSession(deps.fetch, deps.mcpUrl, tokens.accessToken);
  let refreshedOnRefusal = false;

  async function withAuth<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof McpUnauthorised)) throw error;
      if (refreshedOnRefusal) {
        await deps.store.markExpired(owner, 'access token refused after refresh');
        throw new WisprAuthExpired('access token refused after refresh');
      }
      refreshedOnRefusal = true;
      await refresh();
      session = mcpSession(deps.fetch, deps.mcpUrl, tokens.accessToken);
      return withAuth(call);
    }
  }

  return {
    listTools: () => withAuth(() => session.listTools()),
    async searchMeetings({ since, until, cursor, limit = 50 }) {
      const raw = (await withAuth(() =>
        session.callTool(TOOLS.search, { since, sort: 'start', limit, ...(until ? { until } : {}), ...(cursor ? { cursor } : {}) }),
      )) as Record<string, unknown> | unknown[] | null;
      const list = Array.isArray(raw) ? raw : ((raw?.meetings ?? raw?.results ?? []) as unknown[]);
      const next = !Array.isArray(raw) && raw && raw.has_more === true ? str(raw.next_cursor) : null;
      return { meetings: (Array.isArray(list) ? list : []).map(meetingRef).filter((m): m is WisprMeetingRef => m !== null), ...(next ? { nextCursor: next } : {}) };
    },
    async getMeeting(id) {
      return meetingOf(await withAuth(() => session.callTool(TOOLS.get, { meeting_id: id })), id);
    },
    async participants(id) {
      const raw = await withAuth(() => session.callTool(TOOLS.participants, { meeting_id: id }));
      const people = participantsOf(raw);
      return { people, selfName: selfNameOf(raw, people) };
    },
  };
}
