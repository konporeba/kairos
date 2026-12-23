// The concrete ToolDeps behind the S-18 tool handlers (kairos-mcp/tools.ts), shared by every
// function that acts as the owner through them: kairos-mcp (the owner's AI tools) and task-chat
// (the in-app chat, S-17). Reads use the server's key with an explicit owner filter; every write is
// one call of public.apply_agent_changes under `clientId`, so it is logged in ai_changes and
// undoable; created tasks go to the AI sort after the reply.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { deps as sortDeps } from '../ai-sort/deps.ts';
import { sortOwnerTasks } from '../ai-sort/sort.ts';
import { type AgentChange, type ApplyResult, type AttachmentSummary, type Containers, type DayPlanData, TASK_COLUMNS, TASK_LIST_COLUMNS, type TaskRow, type ToolDeps } from '../kairos-mcp/tools.ts';
import { inBackground } from './background.ts';
import { today } from './http.ts';

type Check = <T>(result: { data: T; error: { message: string } | null }, what: string) => T;
const check: Check = ({ data, error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};

/**
 * ToolDeps for one owner and caller. `clientName` gives the name the AI activity list shows; it is
 * asked once, on the first write, and null keeps the name the database already holds.
 */
export function agentDeps(db: SupabaseClient, owner: string, clientId: string, clientName: () => Promise<string | null>): ToolDeps {
  let name: Promise<string | null> | undefined;
  let zone: Promise<string | null> | undefined;
  const timeZone = () =>
    (zone ??= (async () => {
      const { data } = await db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle();
      return (data as { time_zone?: string } | null)?.time_zone ?? null;
    })());
  // Reads by id (get_task, search_tasks, the repeat copy) carry notes; lists and the day plan don't.
  const tasks = (columns = TASK_LIST_COLUMNS) => db.from('tasks').select(columns).eq('owner_id', owner).is('deleted_at', null);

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
      return check(await tasks(TASK_COLUMNS).in('id', ids), 'read tasks') as unknown as TaskRow[];
    },
    async attachmentsFor(taskIds) {
      if (taskIds.length === 0) return [];
      const result = await db
        .from('task_attachments')
        .select('task_id,name,mime_type,size_bytes')
        .eq('owner_id', owner)
        .in('task_id', taskIds)
        .is('removed_at', null)
        .is('purged_at', null)
        .order('created_at')
        .order('id');
      return (check(result, 'read attachments') ?? []) as unknown as AttachmentSummary[];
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
        await db.rpc('apply_agent_changes', { p_owner: owner, p_client_id: clientId, p_client_name: await (name ??= clientName()), p_changes: changes }),
        'save',
      ) as ApplyResult;
    },
    sortCreated(ids) {
      void inBackground(() => sortOwnerTasks(sortDeps(db), owner, { ids, limit: ids.length }), `AI sort of tasks created by ${clientId}`);
    },
    newId: () => crypto.randomUUID(),
  };
}
