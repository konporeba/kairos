// Chat with tasks (S-17, FR-010, FR-038): the shapes the task-chat function returns and the pure
// helpers the chat screen uses. Messages live on the server (public.chat_messages, kept 7 days,
// 50 per conversation); they are not synced. Mirrors supabase/functions/task-chat/chat.ts.
import type { AiChange } from '@/lib/ai-changes';

export type Choice = { label: string; task_ids: string[] };
export type Proposal = {
  steps: { tool: string; args: Record<string, unknown> }[];
  task_count: number;
  summary: string;
  tasks: { id: string | null; title: string }[];
};
export type ProposalStatus = 'pending' | 'confirmed' | 'cancelled' | 'failed';

/** A public.chat_messages row. */
export type ChatMessage = {
  id: string;
  task_id: string | null;
  role: 'owner' | 'assistant';
  body: string;
  status: 'done' | 'failed';
  choices: Choice[] | null;
  proposal: Proposal | null;
  proposal_status: ProposalStatus | null;
  batch_ids: string[];
  picked_task_ids: string[] | null;
  created_at: string;
};

/** Server codes, plus the app's own: no connection, or signed out. */
export type ChatErrorCode = 'cap' | 'not_found' | 'not_pending' | 'provider' | 'timeout' | 'limit' | 'server' | 'network' | 'auth';
export type ChatEvent =
  | { type: 'status'; text: string }
  | { type: 'message'; owner?: ChatMessage; reply: ChatMessage }
  | { type: 'error'; code: ChatErrorCode; text: string; owner?: ChatMessage; applied?: ChatMessage };
/** How a request ended: its last event. */
export type ChatResult = Exclude<ChatEvent, { type: 'status' }>;

export type ChatRequest =
  | { taskId: string | null; message: string; pickedTaskIds?: string[] | null }
  | { action: 'confirm' | 'cancel'; messageId: string };

export const MAX_MESSAGE = 2000;
export const OFFLINE_TEXT = 'Chat needs a connection';
export const CAP_TEXT = "Today's 100 chat messages are used up. Chat again tomorrow.";

/** What the owner is told when a request ended without a saved reply. */
export function errorText(result: Extract<ChatResult, { type: 'error' }>): string {
  switch (result.code) {
    case 'cap':
      return CAP_TEXT;
    case 'network':
      return "Couldn't reach Kairos. Check the connection and send again.";
    case 'auth':
      return 'Sign in again to chat.';
    case 'not_found':
      return 'This task is gone, so its chat is closed.';
    case 'not_pending':
      return 'That change is no longer waiting for Confirm.';
    case 'server':
      // The server's text says whether changes were made (and so whether to resend).
      return `Chat stopped: ${result.text}`;
    default:
      return `Chat stopped: ${result.text} Send again to retry.`;
  }
}

/** "Chat" or "Chat · <task title>". */
export function chatTitle(task: { title: string } | null | undefined): string {
  return task ? `Chat · ${task.title}` : 'Chat';
}

export type ReplyState = 'done' | 'failed' | 'choices' | 'proposal-pending' | 'confirmed' | 'cancelled' | 'proposal-failed';

/** What a reply shows besides its text. */
export function replyState(m: Pick<ChatMessage, 'status' | 'choices' | 'proposal' | 'proposal_status'>): ReplyState {
  if (m.status === 'failed') return 'failed';
  if (m.proposal) {
    if (m.proposal_status === 'pending') return 'proposal-pending';
    if (m.proposal_status === 'confirmed') return 'confirmed';
    if (m.proposal_status === 'failed') return 'proposal-failed';
    return 'cancelled';
  }
  if (m.choices && m.choices.length > 0) return 'choices';
  return 'done';
}

/** The AI log rows a reply's Undo reverts: the active changes of its batches. */
export function undoIdsFor(message: Pick<ChatMessage, 'batch_ids'>, aiChanges: Pick<AiChange, 'id' | 'batchId' | 'kind' | 'status'>[]): string[] {
  const batches = new Set(message.batch_ids);
  return aiChanges.filter((c) => c.batchId !== null && batches.has(c.batchId) && c.kind === 'applied' && c.status === 'active').map((c) => c.id);
}

/**
 * Whether a reply's changes are all undone already: the device holds rows of its batches and none
 * is still active. False while the rows haven't synced yet, so Undo shows until it is known.
 */
export function allUndone(message: Pick<ChatMessage, 'batch_ids'>, aiChanges: Pick<AiChange, 'batchId' | 'kind' | 'status'>[]): boolean {
  if (message.batch_ids.length === 0) return false;
  const batches = new Set(message.batch_ids);
  const rows = aiChanges.filter((c) => c.batchId !== null && batches.has(c.batchId) && c.kind === 'applied');
  return rows.length > 0 && rows.every((c) => c.status !== 'active');
}

/** A proposal card's task lines: the first 10, then "and N more". */
export function proposalLines(p: Pick<Proposal, 'tasks' | 'task_count'>): string[] {
  const shown = p.tasks.slice(0, 10).map((t) => t.title);
  const more = p.task_count - shown.length;
  return more > 0 ? [...shown, `and ${more} more`] : shown;
}

/** The owner message a failed reply answered, to send again. */
export function retryOf(messages: ChatMessage[], failedId: string): ChatMessage | null {
  const at = messages.findIndex((m) => m.id === failedId);
  for (let i = at - 1; i >= 0; i--) if (messages[i].role === 'owner') return messages[i];
  return null;
}

/** The conversation after a request: the owner message and the reply put in place, by id. */
export function withResult(messages: ChatMessage[], pendingId: string | null, result: ChatResult): ChatMessage[] {
  const owner = result.owner;
  const reply = result.type === 'message' ? result.reply : result.applied;
  let next = messages.filter((m) => m.id !== pendingId);
  for (const m of [owner, reply]) {
    if (!m) continue;
    const at = next.findIndex((x) => x.id === m.id);
    next = at >= 0 ? next.map((x, i) => (i === at ? m : x)) : [...next, m];
  }
  return next;
}
