// Helpers every Kairos edge function shares: CORS, JSON replies, the server's own database
// key, the owner's identity from their JWT, and "today" in the owner's time zone.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function secretKey(): string {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) {
    try {
      const parsed = JSON.parse(keys) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // fall through to the legacy key
    }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!legacy) throw new Error('No Supabase secret key in the environment');
  return legacy;
}

/** A database client with the server's key (bypasses RLS: every query must filter by owner). */
export function adminClient(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL') ?? '', secretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function bearer(req: Request): string {
  return req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
}

/**
 * The OAuth client a token was issued to (an AI tool, S-18), or null for the app's own session.
 * Reads the payload only: call it on a token `auth.getUser` has already accepted.
 */
export function tokenClientId(token: string): string | null {
  try {
    const part = token.split('.')[1] ?? '';
    const payload = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')), (c) => c.charCodeAt(0)),
    )) as { client_id?: unknown };
    return typeof payload.client_id === 'string' && payload.client_id !== '' ? payload.client_id : null;
  } catch {
    return null;
  }
}

async function userOf(db: SupabaseClient, token: string): Promise<string | null> {
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  return error || !data?.user ? null : data.user.id;
}

/**
 * The signed-in owner's id from the request's Bearer JWT, or null. An AI tool's token (S-18)
 * is refused: tools reach Kairos only through kairos-mcp, which logs what they change.
 */
export async function ownerOf(db: SupabaseClient, req: Request): Promise<string | null> {
  const token = bearer(req);
  if (tokenClientId(token) !== null) return null;
  return await userOf(db, token);
}

/** The owner and the AI tool behind a request to kairos-mcp (S-18), or null for any other token. */
export async function toolOf(db: SupabaseClient, req: Request): Promise<{ owner: string; clientId: string } | null> {
  const token = bearer(req);
  const clientId = tokenClientId(token);
  if (clientId === null) return null;
  const owner = await userOf(db, token);
  return owner === null ? null : { owner, clientId };
}

/** Compares in time independent of where the strings differ. */
export function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Today's date (YYYY-MM-DD) in the owner's time zone (owner_settings.time_zone); Warsaw if unknown or invalid. */
export function today(timeZone?: string | null): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Europe/Warsaw' }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date());
  }
}

/** The AI's view of the owner: lists, the most used tags (at most 50: review F10) and time zone. */
export const AI_TAG_LIMIT = 50;
