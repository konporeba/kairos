import assert from 'node:assert/strict';

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { ownerOf, today, tokenClientId, toolOf } from './http.ts';

Deno.test("today() follows the owner's time zone and falls back to Warsaw (review F10)", () => {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  assert.match(today('America/Los_Angeles'), iso);
  assert.equal(today('Not/AZone'), today());
  assert.equal(today(null), today('Europe/Warsaw'));
});

// --- S-18: AI tool tokens --------------------------------------------------------------------

const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: 'ES256' })}.${b64url(claims)}.sig`;
const OWNER = '1b000000-0000-4000-8000-000000000001';
const ownerToken = jwt({ sub: OWNER, role: 'authenticated' });
const toolToken = jwt({ sub: OWNER, role: 'authenticated', client_id: 'tool-1' });

/** A client whose auth accepts every token as the owner's (or none). */
function fakeDb(accepts = true): SupabaseClient {
  return {
    auth: {
      getUser: (_token: string) =>
        Promise.resolve(accepts ? { data: { user: { id: OWNER } }, error: null } : { data: { user: null }, error: { message: 'bad jwt' } }),
    },
  } as unknown as SupabaseClient;
}
const req = (token?: string) => new Request('http://x', { headers: token ? { Authorization: `Bearer ${token}` } : {} });

Deno.test('tokenClientId reads the client_id claim; none, empty or garbage is null', () => {
  assert.equal(tokenClientId(toolToken), 'tool-1');
  assert.equal(tokenClientId(ownerToken), null);
  assert.equal(tokenClientId(jwt({ sub: OWNER, client_id: '' })), null);
  assert.equal(tokenClientId('not-a-jwt'), null);
  assert.equal(tokenClientId(''), null);
});

Deno.test("ownerOf accepts the owner's session and refuses an AI tool's token", async () => {
  assert.equal(await ownerOf(fakeDb(), req(ownerToken)), OWNER);
  assert.equal(await ownerOf(fakeDb(), req(toolToken)), null);
  assert.equal(await ownerOf(fakeDb(), req()), null);
  assert.equal(await ownerOf(fakeDb(false), req(ownerToken)), null);
});

Deno.test("toolOf accepts only a verified AI tool's token", async () => {
  assert.deepEqual(await toolOf(fakeDb(), req(toolToken)), { owner: OWNER, clientId: 'tool-1' });
  assert.equal(await toolOf(fakeDb(), req(ownerToken)), null);
  assert.equal(await toolOf(fakeDb(false), req(toolToken)), null);
  assert.equal(await toolOf(fakeDb(), req()), null);
});
