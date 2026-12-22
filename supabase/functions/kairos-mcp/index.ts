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

import { adminClient, json, today, toolOf } from '../_shared/http.ts';
import { deps as sortDeps } from '../ai-sort/deps.ts';
import { sortOwnerTasks } from '../ai-sort/sort.ts';
import { type AgentChange, type ApplyResult, buildServer, type Containers, type DayPlanData, TASK_COLUMNS, type TaskRow, type ToolDeps } from './tools.ts';

type Check = <T>(result: { data: T; error: { message: string } | null }, what: string) => T;
const check: Check = ({ data, error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};

/** Runs work after the reply when the runtime allows it (Supabase background tasks), else waits. */
async function background(work: Promise<unknown>): Promise<void> {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(work);
  else await work;
}

function toolDeps(db: SupabaseClient, owner: string, clientId: string, clientName: string): ToolDeps {
  let zone: Promise<string | null> | undefined;
  const timeZone = () =>
    (zone ??= (async () => {
      const { data } = await db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle();
      return (data as { time_zone?: string } | null)?.time_zone ?? null;
    })());
  const tasks = () => db.from('tasks').select(TASK_COLUMNS).eq('owner_id', owner).is('deleted_at', null);

  return {
    today: async () => today(await timeZone()),
    async listTasks(f) {
      let q = tasks();
      if (f.status === 'open') q = q.is('completed_at', null);
      if (f.status === 'completed') q = q.not('completed_at', 'is', null);
      if (f.listId) q = q.eq('list_id', f.listId);
      if (f.projectId) q = q.eq('project_id', f.projectId);
      if (f.parentId) q = q.eq('parent_id', f.parentId);
      if (f.tagId) q = q.contains('tag_ids', [f.tagId]);
      if (f.dueFrom) q = q.gte('due_date', f.dueFrom);
      if (f.dueTo) q = q.lte('due_date', f.dueTo);
      const result = await q
        .order('due_date', { ascending: true, nullsFirst: false })
        .order('captured_at', { ascending: false })
        .order('id')
        .range(f.offset, f.offset + f.limit - 1);
      return check(result, 'read tasks') as unknown as TaskRow[];
    },
    async tasksByIds(ids) {
      if (ids.length === 0) return [];
      return check(await tasks().in('id', ids), 'read tasks') as unknown as TaskRow[];
    },
    async searchTaskIds(query, includeCompleted, limit) {
      const rows = check(
        await db.rpc('agent_search_tasks', { p_owner: owner, p_query: query, p_include_completed: includeCompleted, p_limit: limit }),
        'search tasks',
      ) as { id: string }[] | null;
      return (rows ?? []).map((r) => r.id);
    },
    async containers(): Promise<Containers> {
      const live = (table: string, columns: string) => db.from(table).select(columns).eq('owner_id', owner).is('deleted_at', null).order('name');
      const [lists, folders, tags, projects] = await Promise.all([
        live('lists', 'id,name,folder_id'),
        live('folders', 'id,name'),
        live('tags', 'id,name'),
        db.from('projects').select('id,name').eq('owner_id', owner).is('deleted_at', null).is('completed_at', null).order('name'),
      ]);
      return {
        lists: check(lists, 'read lists') as unknown as Containers['lists'],
        folders: check(folders, 'read folders') as unknown as Containers['folders'],
        tags: check(tags, 'read tags') as unknown as Containers['tags'],
        projects: check(projects, 'read projects') as unknown as Containers['projects'],
      };
    },
    async dayPlan(date, includeOverdue): Promise<DayPlanData> {
      const due = includeOverdue ? `due_date.lte.${date}` : `due_date.eq.${date}`;
      const [plan, meetings, settings, dayTasks] = await Promise.all([
        db.from('day_plans').select('task_order,pins,approved_at,day_off').eq('owner_id', owner).eq('plan_date', date).maybeSingle(),
        db.from('meetings').select('title,starts_at,ends_at').eq('owner_id', owner).eq('plan_date', date).is('deleted_at', null).order('starts_at'),
        db.from('owner_settings').select('time_zone,work_start,work_end,best_start,best_end,work_days').eq('owner_id', owner).maybeSingle(),
        tasks().is('completed_at', null).or(`${due},start_date.eq.${date}`).order('due_date', { nullsFirst: false }).limit(200),
      ]);
      return {
        plan: check(plan, 'read day plan') as DayPlanData['plan'],
        meetings: (check(meetings, 'read meetings') ?? []) as DayPlanData['meetings'],
        settings: check(settings, 'read settings') as DayPlanData['settings'],
        tasks: check(dayTasks, 'read tasks') as unknown as TaskRow[],
      };
    },
    async apply(changes: AgentChange[]): Promise<ApplyResult> {
      return check(
        await db.rpc('apply_agent_changes', { p_owner: owner, p_client_id: clientId, p_client_name: clientName, p_changes: changes }),
        'save',
      ) as ApplyResult;
    },
    sortCreated(ids) {
      const work = sortOwnerTasks(sortDeps(db), owner, { ids, limit: ids.length }).catch((error) =>
        console.error('kairos-mcp: AI sort of created tasks failed (the sweep retries)', error instanceof Error ? error.message : error),
      );
      void background(work);
    },
    newId: () => crypto.randomUUID(),
  };
}

/** The tool's name as it registered with Supabase Auth, for the AI activity list. */
async function clientName(db: SupabaseClient, clientId: string): Promise<string> {
  try {
    const { data } = await db.auth.admin.oauth.getClient(clientId);
    const name = data?.client_name?.trim();
    return name ? name.slice(0, 200) : 'AI tool';
  } catch {
    return 'AI tool';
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

  const name = await clientName(db, tool.clientId);
  const deps = toolDeps(db, tool.owner, tool.clientId, name);
  const handler = createMcpHandler(() => buildServer(deps));
  return await handler.fetch(req);
});
