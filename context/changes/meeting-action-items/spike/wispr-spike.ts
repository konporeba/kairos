// S-12 phase 1 live check: signs in to Wispr Flow once (browser), then records what the plan
// depends on — OAuth endpoints, token shape and rotation, the MCP tool list, and one raw reply
// each from search / get-meeting / participants. Uses the real supabase/functions/_shared/wispr.ts.
//
// Run from the repo root (needs a Notetaker meeting in the last 14 days):
//   npx -y deno@2.9.9 run --allow-net --allow-read --allow-write --allow-run=open \
//     context/changes/meeting-action-items/spike/wispr-spike.ts [mcp-url]
//
// Everything is written to spike/out/ (gitignored): it holds tokens and real meeting content.
// Anonymise before copying anything into supabase/functions/meeting-notes/fixtures/.
import {
  authorizeUrl,
  DEFAULT_WISPR_MCP_URL,
  discover,
  exchangeCode,
  mcpSession,
  pkceChallenge,
  randomToken,
  refreshTokens,
  register,
  type Tokens,
  type WisprClientRecord,
} from '../../../../supabase/functions/_shared/wispr.ts';

const OUT = new URL('./out/', import.meta.url);
const PORT = 8976;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const mcpUrl = Deno.args[0] || DEFAULT_WISPR_MCP_URL;

await Deno.mkdir(OUT, { recursive: true });
const write = (name: string, value: unknown) =>
  Deno.writeTextFile(new URL(name, OUT), JSON.stringify(value, null, 2), { mode: 0o600 });

async function readJson<T>(name: string): Promise<T | null> {
  try {
    return JSON.parse(await Deno.readTextFile(new URL(name, OUT))) as T;
  } catch {
    return null;
  }
}

async function signIn(): Promise<{ client: WisprClientRecord; tokens: Tokens }> {
  const server = await discover(fetch, mcpUrl);
  await write('discovery.json', server);
  console.log('Authorization server:', server.authorizationEndpoint, '| registration:', server.registrationEndpoint ?? 'none');

  const client = await register(fetch, server, REDIRECT);
  const verifier = randomToken();
  const state = randomToken();
  const url = authorizeUrl(client, state, await pkceChallenge(verifier));

  const code = await new Promise<string>((resolve, reject) => {
    const httpServer = Deno.serve({ port: PORT, hostname: '127.0.0.1', onListen: () => {} }, (req) => {
      const params = new URL(req.url).searchParams;
      if (params.get('state') !== state) return new Response('Unknown state', { status: 400 });
      const got = params.get('code');
      setTimeout(() => httpServer.shutdown(), 100);
      if (!got) {
        reject(new Error(`sign-in failed: ${params.get('error') ?? 'no code'} ${params.get('error_description') ?? ''}`));
        return new Response('Sign-in failed — see the terminal.');
      }
      resolve(got);
      return new Response('Signed in. You can close this tab and return to the terminal.');
    });
    console.log('\nOpen this URL to sign in to Wispr Flow (finish within 5 minutes):\n' + url + '\n');
    new Deno.Command('open', { args: [url] }).spawn();
  });

  const tokens = await exchangeCode(fetch, client, code, verifier);
  await write('client.json', client);
  await write('tokens.json', tokens);
  return { client, tokens };
}

const saved = (await readJson<WisprClientRecord>('client.json')) && (await readJson<Tokens>('tokens.json'));
const { client, tokens } = saved
  ? { client: (await readJson<WisprClientRecord>('client.json'))!, tokens: saved }
  : await signIn();

const findings: Record<string, unknown> = {
  mcpUrl,
  tokenEndpoint: client.token_endpoint,
  clientSecretIssued: client.client_secret !== null,
  tokenAuthMethod: client.token_auth_method,
  refreshTokenIssued: tokens.refreshToken !== null,
  accessTokenExpiresAt: tokens.expiresAt,
};

const session = mcpSession(fetch, mcpUrl, tokens.accessToken);
const tools = (await session.listTools()) as { tools?: { name: string; inputSchema?: { properties?: Record<string, unknown>; required?: string[] } }[] };
await write('tools.json', tools);
findings.tools = (tools.tools ?? []).map((t) => ({ name: t.name, args: Object.keys(t.inputSchema?.properties ?? {}), required: t.inputSchema?.required ?? [] }));

const toolByName = (name: string) => tools.tools?.find((t) => t.name === name);
const idArg = (name: string) => toolByName(name)?.inputSchema?.required?.[0] ?? 'meeting_id';

const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
const search = await session.callTool('search_meetings', { since });
await write('search_meetings.json', search);

const list = (Array.isArray(search) ? search : ((search as Record<string, unknown>)?.meetings ?? [])) as Record<string, unknown>[];
const first = list[0];
const firstId = first ? (first.id ?? first.meeting_id) : null;
if (typeof firstId === 'string') {
  await write('get_meeting.json', await session.callTool('get_meeting', { [idArg('get_meeting')]: firstId }));
  if (toolByName('get_meeting_participants_enriched')) {
    await write('participants.json', await session.callTool('get_meeting_participants_enriched', { [idArg('get_meeting_participants_enriched')]: firstId }));
  }
  findings.sampleMeetingKeys = Object.keys(first);
} else {
  findings.sampleMeetingKeys = 'no meeting in the last 14 days';
}

if (tokens.refreshToken) {
  const next = await refreshTokens(fetch, client, tokens.refreshToken);
  findings.refreshRotates = next.refreshToken !== tokens.refreshToken;
  findings.refreshedAccessExpiresAt = next.expiresAt;
  await write('tokens.json', next);
}

await write('findings.json', findings);
console.log('\nFindings (also in spike/out/findings.json):\n' + JSON.stringify(findings, null, 2));
