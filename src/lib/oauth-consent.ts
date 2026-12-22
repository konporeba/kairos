// The OAuth consent screen (S-18): an AI tool asks to act for the owner through kairos-mcp.
// Supabase Auth's OAuth 2.1 server sends the browser to /oauth/consent?authorization_id=…;
// the screen shows who is asking and sends the owner's answer back. Supabase checks the
// client's registered redirect URI, so the URL it returns is where the browser goes next. With
// dynamic registration anyone can register a client under any name, so the screen also shows
// where access is sent, and only an https, local or app address is ever followed.
import { Linking, Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

export type ConsentRequest = {
  authorizationId: string;
  clientName: string;
  clientUri: string | null;
  /** Where the tool receives access: a host, or an app's scheme. */
  redirectHost: string;
  email: string;
};

export type ConsentState =
  | { kind: 'ask'; request: ConsentRequest }
  /** Already allowed before: go straight back to the tool. */
  | { kind: 'redirect'; url: string }
  | { kind: 'error'; message: string };

type Details =
  | {
      authorization_id: string;
      redirect_uri?: string | null;
      client: { name?: string | null; uri?: string | null };
      user: { email?: string | null };
    }
  | { redirect_url: string };

const EXPIRED = 'This sign-in request has expired or was already used. Start connecting again from your AI tool.';
export const UNSAFE_REDIRECT = "This AI tool's return address isn't one Kairos sends access to. Nothing was shared.";

const BLOCKED_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file', 'blob', 'about']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Splits a URL into its scheme and host (no user info, no port). */
function partsOf(url: string): { scheme: string; host: string } | null {
  const match = /^([a-z][a-z0-9+.-]*):(?:\/\/([^/?#]*))?/i.exec(url.trim());
  if (!match) return null;
  const authority = match[2] ?? '';
  const host = authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d*$/, '').toLowerCase();
  return { scheme: match[1].toLowerCase(), host };
}

/** Only an https address, a local http address or an app's own scheme receives access. */
export function isSafeRedirect(url: string): boolean {
  const parts = partsOf(url);
  if (!parts || BLOCKED_SCHEMES.has(parts.scheme)) return false;
  if (parts.scheme === 'https') return parts.host !== '';
  if (parts.scheme === 'http') return LOCAL_HOSTS.has(parts.host);
  return true;
}

/** What the screen names as the place access goes: "claude.ai", "localhost", "cursor://". */
export function redirectHost(url: string | null | undefined): string {
  const parts = url ? partsOf(url) : null;
  if (!parts) return 'an unknown address';
  if (parts.scheme === 'http' || parts.scheme === 'https') return parts.host || 'an unknown address';
  return `${parts.scheme}://`;
}

/** What the consent screen shows for Supabase's answer about one request. */
export function consentStateOf(result: { data: Details | null; error: { status?: number; message: string } | null }): ConsentState {
  if (result.error || !result.data) {
    const status = result.error?.status;
    return { kind: 'error', message: status === 404 || status === 400 ? EXPIRED : "Couldn't load this request. Check your connection and try again." };
  }
  if ('redirect_url' in result.data) return { kind: 'redirect', url: result.data.redirect_url };
  const name = result.data.client.name?.trim();
  return {
    kind: 'ask',
    request: {
      authorizationId: result.data.authorization_id,
      clientName: name ? name : 'An AI tool',
      clientUri: result.data.client.uri?.trim() || null,
      redirectHost: redirectHost(result.data.redirect_uri),
      email: result.data.user.email ?? '',
    },
  };
}

/** Reads one request. */
export async function loadConsent(authorizationId: string): Promise<ConsentState> {
  if (!authorizationId) return { kind: 'error', message: EXPIRED };
  try {
    return consentStateOf(await supabase.auth.oauth.getAuthorizationDetails(authorizationId));
  } catch {
    return { kind: 'error', message: "Couldn't load this request. Check your connection and try again." };
  }
}

/** Sends the owner's answer; resolves with where to go next, or an error message. */
export async function answerConsent(authorizationId: string, allow: boolean): Promise<{ url: string } | { message: string }> {
  try {
    const options = { skipBrowserRedirect: true };
    const { data, error } = allow
      ? await supabase.auth.oauth.approveAuthorization(authorizationId, options)
      : await supabase.auth.oauth.denyAuthorization(authorizationId, options);
    if (error || !data?.redirect_url) {
      return { message: error?.status === 404 || error?.status === 400 ? EXPIRED : "Couldn't send your answer. Try again." };
    }
    return { url: data.redirect_url };
  } catch {
    return { message: "Couldn't send your answer. Check your connection and try again." };
  }
}

/** Hands the browser back to the AI tool; false (and nothing opened) for an unsafe address. */
export function returnToTool(url: string): boolean {
  if (!isSafeRedirect(url)) return false;
  if (Platform.OS === 'web') globalThis.location?.assign(url);
  else void Linking.openURL(url);
  return true;
}
