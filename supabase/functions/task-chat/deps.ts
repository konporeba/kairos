// task-chat's I/O: the chat store over public.chat_messages, the model call and the S-18 tool deps
// as "Kairos chat". Used by index.ts and by the hand-run live check. The server key bypasses RLS:
// every query filters by owner.
import type Anthropic from 'npm:@anthropic-ai/sdk@1.20.0';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { agentDeps } from '../_shared/agent-deps.ts';
import { CHAT_MODEL, createClaude, toolTurn } from '../_shared/claude.ts';
import { CHAT_CLIENT_ID, CHAT_CLIENT_NAME, type ChatDeps, type ChatMessage, ChatRefusal, type ChatStore, MAX_TOKENS, type ModelBlock, type ModelTurn, type ResearchRun } from './chat.ts';

const COLUMNS = 'id,task_id,role,body,status,choices,proposal,proposal_status,batch_ids,picked_task_ids,created_at';

type Result<T> = { data: T; error: { message: string; code?: string } | null };
function check<T>({ data, error }: Result<T>, what: string): T {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

export function chatStore(db: SupabaseClient, owner: string): ChatStore {
  const messages = () => db.from('chat_messages');

  return {
    async begin(taskId) {
      const { error } = await db.rpc('chat_begin_message', { p_owner: owner, p_task: taskId });
      if (!error) return;
      if (error.code === '54000') throw new ChatRefusal('cap', error.message);
      if (error.code === 'P0002') throw new ChatRefusal('not_found', error.message);
      throw new Error(`begin chat message: ${error.message}`);
    },
    async insert(row) {
      return check(await messages().insert({ owner_id: owner, ...row }).select(COLUMNS).single(), 'save chat message') as unknown as ChatMessage;
    },
    async history(taskId, limit) {
      const all = messages().select(COLUMNS).eq('owner_id', owner);
      const q = taskId === null ? all.is('task_id', null) : all.eq('task_id', taskId);
      const rows = check(await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit), 'read chat') as unknown as ChatMessage[];
      return rows.reverse();
    },
    async get(id) {
      return check(await messages().select(COLUMNS).eq('owner_id', owner).eq('id', id).maybeSingle(), 'read chat message') as unknown as ChatMessage | null;
    },
    async moveProposal(id, from, to) {
      return check(
        await messages().update({ proposal_status: to }).eq('owner_id', owner).eq('id', id).eq('proposal_status', from).select(COLUMNS).maybeSingle(),
        'update proposal',
      ) as unknown as ChatMessage | null;
    },
    async update(id, patch) {
      return check(await messages().update(patch).eq('owner_id', owner).eq('id', id).select(COLUMNS).single(), 'update chat message') as unknown as ChatMessage;
    },
    async cancelPending(taskId) {
      const all = messages().update({ proposal_status: 'cancelled' }).eq('owner_id', owner).eq('proposal_status', 'pending');
      const q = taskId === null ? all.is('task_id', null) : all.eq('task_id', taskId);
      check(await q, 'cancel proposal');
    },
    async research(taskId) {
      return check(
        await db
          .from('research_runs')
          .select('kind,query,result,chosen_index,finished_at')
          .eq('owner_id', owner)
          .eq('task_id', taskId)
          .eq('status', 'done')
          .order('finished_at', { ascending: false })
          .limit(2),
        'read research',
      ) as unknown as ResearchRun[];
    },
  };
}

/** Claude Sonnet with the chat's tools; the client is created on the first call. */
export function chatModel(apiKey: string | undefined): ModelTurn {
  let client: Anthropic | undefined;
  return async (req) => {
    client ??= createClaude(apiKey);
    const out = await toolTurn(client, {
      model: CHAT_MODEL,
      system: req.system,
      messages: req.messages as unknown as Anthropic.MessageParam[],
      tools: req.tools as unknown as Anthropic.Tool[],
      maxTokens: MAX_TOKENS,
      timeoutMs: req.timeoutMs,
    });
    return { content: out.content as unknown as ModelBlock[], stop_reason: out.stop_reason };
  };
}

export function chatDeps(db: SupabaseClient, owner: string, model: ModelTurn): ChatDeps {
  let zone: Promise<string> | undefined;
  return {
    model,
    tools: agentDeps(db, owner, CHAT_CLIENT_ID, () => Promise.resolve(CHAT_CLIENT_NAME)),
    store: chatStore(db, owner),
    timeZone: () =>
      (zone ??= (async () => {
        const { data } = await db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle();
        const tz = (data as { time_zone?: string } | null)?.time_zone;
        try {
          if (tz) new Intl.DateTimeFormat('en', { timeZone: tz });
          return tz || 'Europe/Warsaw';
        } catch {
          return 'Europe/Warsaw';
        }
      })()),
    clock: () => Date.now(),
    now: () => new Date(),
  };
}
