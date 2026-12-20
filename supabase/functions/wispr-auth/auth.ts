// The owner's Wispr Flow sign-in (S-12): start (a URL to Wispr's sign-in page) and finish
// (Wispr's redirect back with a code). Pure apart from the injected fetch and store.
import {
  authorizeUrl,
  discover,
  exchangeCode,
  pkceChallenge,
  randomToken,
  register,
  type Tokens,
  type WisprClientRecord,
} from '../_shared/wispr.ts';

export type AuthStore = {
  getClient(owner: string): Promise<WisprClientRecord | null>;
  saveClient(owner: string, client: WisprClientRecord): Promise<void>;
  putState(state: string, owner: string, verifier: string, returnOrigin: string): Promise<void>;
  /** Consumes a state; null when unknown, used or expired. */
  takeState(state: string): Promise<{ owner_id: string; code_verifier: string; return_origin: string } | null>;
  saveTokens(owner: string, tokens: Tokens): Promise<void>;
  disconnect(owner: string): Promise<void>;
};

export type AuthDeps = {
  fetch: typeof fetch;
  store: AuthStore;
  mcpUrl: string;
  /** This function's own URL: Wispr redirects here. */
  redirectUri: string;
  /** Origins the app runs on (KAIROS_APP_ORIGINS); the only places a finished sign-in returns to. */
  appOrigins: string[];
};

/** KAIROS_APP_ORIGINS: comma-separated origins, e.g. "https://kairos.example.com,http://localhost:8081". */
export function originsFrom(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter((s) => /^https?:\/\/[^/]+$/.test(s));
}

export class BadOrigin extends Error {}

/** Starts a sign-in: registers Kairos with Wispr when needed and returns the sign-in URL. */
export async function startSignIn(deps: AuthDeps, owner: string, returnOrigin: unknown): Promise<string> {
  const origin = typeof returnOrigin === 'string' ? returnOrigin.replace(/\/$/, '') : '';
  if (!deps.appOrigins.includes(origin)) throw new BadOrigin('return origin not allowed');

  let client = await deps.store.getClient(owner);
  if (!client || client.redirect_uri !== deps.redirectUri) {
    client = await register(deps.fetch, await discover(deps.fetch, deps.mcpUrl), deps.redirectUri);
    await deps.store.saveClient(owner, client);
  }

  const verifier = randomToken();
  const state = randomToken();
  await deps.store.putState(state, owner, verifier, origin);
  return authorizeUrl(client, state, await pkceChallenge(verifier));
}

export type Finish = { redirect: string } | { status: number; text: string };

/**
 * Finishes a sign-in from Wispr's redirect. Without a valid state there is nowhere safe to
 * return to, so the answer is a plain error page; with one, the owner is sent back to the app
 * with ?wispr=connected or ?wispr=failed.
 */
export async function finishSignIn(deps: AuthDeps, params: URLSearchParams): Promise<Finish> {
  const state = params.get('state');
  const taken = state ? await deps.store.takeState(state) : null;
  if (!taken || !deps.appOrigins.includes(taken.return_origin)) {
    return { status: 400, text: 'This Wispr Flow sign-in link has expired or was already used. Start again from Kairos → Account.' };
  }
  const back = (result: 'connected' | 'failed') => ({ redirect: `${taken.return_origin}/account?wispr=${result}` });

  const code = params.get('code');
  if (!code || params.get('error')) return back('failed');

  try {
    const client = await deps.store.getClient(taken.owner_id);
    if (!client) return back('failed');
    const tokens = await exchangeCode(deps.fetch, client, code, taken.code_verifier);
    await deps.store.saveTokens(taken.owner_id, tokens);
    return back('connected');
  } catch (error) {
    console.error('wispr-auth: finishing sign-in failed:', error instanceof Error ? error.message : 'error'); // never tokens
    return back('failed');
  }
}
