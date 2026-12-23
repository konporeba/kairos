// The chat's server calls (S-17): send a message or a proposal's Confirm / Cancel to the task-chat
// function and pass its status lines on as they arrive; load and clear a conversation. Online
// only. The function answers in NDJSON and always ends with one message or error event; where a
// streamed body can't be read (some iOS web views), the whole body is read at the end instead.
import type { ChatErrorCode, ChatEvent, ChatMessage, ChatRequest, ChatResult } from '@/lib/chat';
import { supabase } from '@/lib/supabase';
import { supabaseEnv } from '@/lib/supabase-env';

const TIMEOUT_MS = 120_000;
const COLUMNS = 'id,task_id,role,body,status,choices,proposal,proposal_status,batch_ids,picked_task_ids,created_at';

/** The parts of a fetch Response the reader uses (so tests can fake it). */
export type StreamResponse = {
  ok: boolean;
  status: number;
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
  text(): Promise<string>;
};

const failed = (code: ChatErrorCode, text: string): ChatResult => ({ type: 'error', code, text });

function parse(line: string): ChatEvent | null {
  if (!line.trim()) return null;
  try {
    const e = JSON.parse(line) as ChatEvent;
    return e && typeof e === 'object' && typeof e.type === 'string' ? e : null;
  } catch {
    return null;
  }
}

/** Reads the events of a reply, calling `onEvent` for each; resolves with the last message or error. */
export async function readEvents(response: StreamResponse, onEvent: (e: ChatEvent) => void): Promise<ChatResult> {
  if (!response.ok) {
    let text = '';
    try {
      text = ((JSON.parse(await response.text()) as { error?: string }).error ?? '').trim();
    } catch {
      // no readable body
    }
    if (response.status === 401) return failed('auth', text || 'unauthorised');
    if (response.status === 404) return failed('not_found', text || 'not found');
    if (response.status === 409) return failed('not_pending', text || 'not pending');
    return failed('server', text || `HTTP ${response.status}`);
  }

  let result: ChatResult | null = null;
  const take = (line: string) => {
    const e = parse(line);
    if (!e) return;
    onEvent(e);
    if (e.type !== 'status') result = e;
  };

  const reader = response.body?.getReader?.();
  if (reader) {
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (value) rest += decoder.decode(value, { stream: !done });
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(take);
      if (done) break;
    }
    take(rest + decoder.decode());
  } else {
    (await response.text()).split('\n').forEach(take);
  }
  return result ?? failed('server', 'The reply ended early.');
}

/** Sends one request; never throws. A network failure or timeout resolves as a 'network' error. */
export async function sendChat(body: ChatRequest, onEvent: (e: ChatEvent) => void = () => {}): Promise<ChatResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { url, anonKey } = supabaseEnv();
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return failed('auth', 'signed out');
    const response = await fetch(`${url}/functions/v1/task-chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return await readEvents(response as unknown as StreamResponse, onEvent);
  } catch {
    return failed('network', 'no connection');
  } finally {
    clearTimeout(timer);
  }
}

/** A conversation's newest 50 messages, oldest first; null when it can't be read now. */
export async function loadChat(taskId: string | null): Promise<ChatMessage[] | null> {
  try {
    const all = supabase.from('chat_messages').select(COLUMNS);
    const q = taskId === null ? all.is('task_id', null) : all.eq('task_id', taskId);
    const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(50);
    if (error || !data) return null;
    return (data as unknown as ChatMessage[]).reverse();
  } catch {
    return null;
  }
}

/** "New chat": deletes the conversation on the server; false when it could not be done now. */
export async function clearChat(taskId: string | null): Promise<boolean> {
  try {
    const { error } = await supabase.rpc('chat_clear', { p_task: taskId });
    return !error;
  } catch {
    return false;
  }
}
