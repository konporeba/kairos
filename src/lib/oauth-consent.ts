// The OAuth consent screen (S-18): an AI tool asks to act for the owner through kairos-mcp.
// Supabase Auth's OAuth 2.1 server sends the browser to /oauth/consent?authorization_id=…;
// the screen shows who is asking and sends the owner's answer back. Supabase checks the
// client's registered redirect URI, so the URL it returns is where the browser goes next.
import { Linking, Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

export type ConsentRequest = { authorizationId: string; clientName: string; clientUri: string | null; email: string };

export type ConsentState =
  | { kind: 'ask'; request: ConsentRequest }
  /** Already allowed before: go straight back to the tool. */
  | { kind: 'redirect'; url: string }
  | { kind: 'error'; message: string };

type Details =
  | { authorization_id: string; client: { name?: string | null; uri?: string | null }; user: { email?: string | null } }
  | { redirect_url: string };

const EXPIRED = 'This sign-in request has expired or was already used. Start connecting again from your AI tool.';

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

/** Hands the browser back to the AI tool. */
export function returnToTool(url: string): void {
  if (Platform.OS === 'web') globalThis.location?.assign(url);
  else void Linking.openURL(url);
}
