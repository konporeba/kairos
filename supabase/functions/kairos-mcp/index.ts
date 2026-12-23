// kairos-mcp (S-18, FR-008): the MCP server through which the owner's AI tools (Claude Code,
// claude.ai, other MCP clients) read and change Kairos tasks. Streamable HTTP, stateless: a fresh
// server per request.
//
// Auth: Supabase Auth's OAuth 2.1 server signs a tool in (consent screen: src/app/oauth/consent.tsx).
// Only a token issued to an OAuth client (a client_id claim) is accepted here, and such a token is
// refused everywhere else (migration 20270113090000), so every change a tool makes goes through
// public.apply_agent_changes and is logged. Reads use the server's key with an explicit owner filter
// (the tool's token cannot read through PostgREST). Without a valid tool token the reply is 401 with
// a WWW-Authenticate pointing at this function's OAuth protected resource metadata
// (<function URL>/oauth-protected-resource), from which MCP clients find Supabase Auth.
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';
import { createMcpHandler } from 'npm:@modelcontextprotocol/server@2.6.0';
import { resourceMetadataResponse, unauthorizedResponse } from 'npm:@supabase/server@1.10.0/oauth-protected-resource';

import { agentDeps } from '../_shared/agent-deps.ts';
import { adminClient, json, toolOf } from '../_shared/http.ts';
import { buildServer } from './tools.ts';

/**
 * The tool's name as it registered with Supabase Auth, for the AI activity list; looked up only
 * when the tool writes. Null when the lookup fails, so the database keeps the stored name.
 */
async function clientName(db: SupabaseClient, clientId: string): Promise<string | null> {
  try {
    const { data, error } = await db.auth.admin.oauth.getClient(clientId);
    if (error) return null;
    return data?.client_name?.trim().slice(0, 200) || null;
  } catch {
    return null;
  }
}

// A stray rejection must not kill the worker mid-request.
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('kairos-mcp: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
});

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.pathname.endsWith('/oauth-protected-resource')) {
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, mcp-protocol-version' },
      });
    }
    return resourceMetadataResponse(req);
  }

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }

  const tool = await toolOf(db, req);
  if (!tool) return unauthorizedResponse(req);

  try {
    const handler = createMcpHandler(() => buildServer(agentDeps(db, tool.owner, tool.clientId, () => clientName(db, tool.clientId))));
    return await handler.fetch(req);
  } catch (error) {
    console.error('kairos-mcp: request failed', error instanceof Error ? error.message : error);
    return json({ error: 'Kairos could not handle this request. Try again.' }, 500);
  }
});
