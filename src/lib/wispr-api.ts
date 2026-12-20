// Server calls for the Wispr Flow connection (S-12): read the status, start a sign-in, disconnect.
import { supabase } from '@/lib/supabase';
import { connectionFromRow, type WisprConnection } from '@/lib/wispr-connection';

const TIMEOUT_MS = 15_000;

/** The connection; undefined when it could not be read (offline, server error). */
export async function fetchWisprConnection(): Promise<WisprConnection | null | undefined> {
  try {
    const { data, error } = await supabase.from('wispr_connections').select('status, connected_at, checked_at').maybeSingle();
    if (error) return undefined;
    return connectionFromRow(data);
  } catch {
    return undefined;
  }
}

/** The Wispr sign-in URL for a sign-in that returns to `returnOrigin`, or an error message. */
export async function startWisprSignIn(returnOrigin: string): Promise<{ url: string } | { error: string }> {
  try {
    const { data, error } = await supabase.functions.invoke<{ authorizeUrl?: string }>('wispr-auth', {
      body: { action: 'start', returnOrigin },
      timeout: TIMEOUT_MS,
    });
    if (error || !data?.authorizeUrl) return { error: "Couldn't reach Wispr Flow. Try again." };
    return { url: data.authorizeUrl };
  } catch {
    return { error: "Couldn't reach Wispr Flow. Try again." };
  }
}

export async function disconnectWispr(): Promise<boolean> {
  try {
    const { error } = await supabase.functions.invoke('wispr-auth', { body: { action: 'disconnect' }, timeout: TIMEOUT_MS });
    return !error;
  } catch {
    return false;
  }
}
