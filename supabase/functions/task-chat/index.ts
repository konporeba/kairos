// task-chat (S-17, FR-010, FR-038): POST with the owner's JWT, one of
//   { taskId?: uuid | null, message: string, pickedTaskIds?: uuid[] }  — an owner message
//   { action: 'confirm' | 'cancel', messageId: uuid }                   — a proposal's buttons
// The reply is NDJSON (application/x-ndjson): { type: 'status', text } lines while it works, then
// exactly one { type: 'message', owner?, reply } or { type: 'error', code, text, owner?, applied? }.
// 401 when signed out or for an AI tool's token (ownerOf); 400 for a bad body; 404 for an unknown
// task or message; 409 for Confirm/Cancel of a proposal that is not pending. The daily cap and AI
// failures come as error events (a failure's reply is saved). See chat.ts for the turn.
// verify_jwt is off for this function (supabase/config.jsonc); the caller is checked here.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { inBackground } from '../_shared/background.ts';
import { adminClient, CORS, json, ownerOf } from '../_shared/http.ts';
import { cancelProposal, type ChatEvent, confirmProposal, readRequest, runTurn } from './chat.ts';
import { chatDeps, chatModel } from './deps.ts';

const encoder = new TextEncoder();
const lineOf = (event: ChatEvent) => encoder.encode(`${JSON.stringify(event)}\n`);

/** Streams the events; refusals that come before any work (404, 409) become plain JSON replies. */
async function respond(events: AsyncGenerator<ChatEvent>): Promise<Response> {
  const first = await events.next();
  if (!first.done && first.value.type === 'error') {
    if (first.value.code === 'not_found') return json({ error: first.value.text }, 404);
    if (first.value.code === 'not_pending') return json({ error: first.value.text }, 409);
  }
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (!first.done) controller.enqueue(lineOf(first.value));
    },
    async pull(controller) {
      if (cancelled) return;
      try {
        const next = await events.next();
        if (cancelled) return;
        if (next.done) controller.close();
        else controller.enqueue(lineOf(next.value));
      } catch (error) {
        console.error('task-chat: stream failed', error instanceof Error ? error.message : error);
        if (cancelled) return;
        controller.enqueue(lineOf({ type: 'error', code: 'server', text: 'Kairos had a problem on its side.' }));
        controller.close();
      }
    },
    async cancel() {
      // The app went away: the turn still finishes and saves its reply, kept alive after the
      // response (Supabase background tasks) so its applied changes keep their Undo on the reply.
      cancelled = true;
      await inBackground(async () => {
        for await (const _ of events) { /* drain */ }
      }, 'task-chat: finishing a request after the app went away');
    },
  });
  return new Response(body, { headers: { ...CORS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// A stray rejection must not kill the worker mid-request.
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('task-chat: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }
  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  const request = readRequest(await req.json().catch(() => null));
  if ('problem' in request) return json({ error: request.problem }, 400);

  const deps = chatDeps(db, owner, chatModel(Deno.env.get('ANTHROPIC_API_KEY')));
  try {
    if (request.kind === 'turn') return await respond(runTurn(deps, request.input));
    if (request.kind === 'confirm') return await respond(confirmProposal(deps, request.messageId));
    return await respond(cancelProposal(deps, request.messageId));
  } catch (error) {
    console.error('task-chat: request failed', error instanceof Error ? error.message : error);
    return json({ error: 'Kairos could not handle this request. Try again.' }, 500);
  }
});
