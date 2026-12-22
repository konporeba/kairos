// The owner's connected AI tools (S-18): each OAuth grant the owner allowed on the consent screen,
// with when the tool last called kairos-mcp (public.agent_clients). Disconnect revokes the grant:
// Supabase Auth ends the tool's sessions and refresh tokens, so its next call gets 401.
import { supabase } from '@/lib/supabase';
import { supabaseEnv } from '@/lib/supabase-env';

export type AgentTool = { clientId: string; name: string; grantedAt: string; lastUsedAt: string | null };

type Grant = { client: { id: string; name?: string | null }; granted_at: string };
type ClientRow = { client_id: string; client_name: string; last_used_at: string };

/** The address an MCP client connects to. */
export function mcpUrl(): string {
  return `${supabaseEnv().url.replace(/\/$/, '')}/functions/v1/kairos-mcp`;
}

/** Grants with their last use, most recently used first (never used: by when allowed). */
export function mergeTools(grants: Grant[], clients: ClientRow[]): AgentTool[] {
  const used = new Map(clients.map((c) => [c.client_id, c]));
  return grants
    .map((g) => {
      const row = used.get(g.client.id);
      const name = g.client.name?.trim() || row?.client_name || 'AI tool';
      return { clientId: g.client.id, name, grantedAt: g.granted_at, lastUsedAt: row?.last_used_at ?? null };
    })
    .sort((a, b) => Date.parse(b.lastUsedAt ?? b.grantedAt) - Date.parse(a.lastUsedAt ?? a.grantedAt) || (a.clientId < b.clientId ? -1 : 1));
}

/** The connected tools, or null when they can't be read now (offline, or AI tool access is off). */
export async function listAgentTools(): Promise<AgentTool[] | null> {
  try {
    const [grants, clients] = await Promise.all([
      supabase.auth.oauth.listGrants(),
      supabase.from('agent_clients').select('client_id, client_name, last_used_at'),
    ]);
    if (grants.error || clients.error) return null;
    return mergeTools((grants.data ?? []) as Grant[], (clients.data ?? []) as ClientRow[]);
  } catch {
    return null;
  }
}

/** Revokes a tool's access; false when it could not be done now. */
export async function disconnectAgentTool(clientId: string): Promise<boolean> {
  try {
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId });
    return !error;
  } catch {
    return false;
  }
}

/** "Used 22 Dec 14:05" / "Connected 20 Dec, not used yet". */
export function toolStatus(tool: AgentTool): string {
  const at = (iso: string) => {
    const d = new Date(iso);
    return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  };
  return tool.lastUsedAt ? `Used ${at(tool.lastUsedAt)}` : `Connected ${at(tool.grantedAt)}, not used yet`;
}
