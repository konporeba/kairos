// Who may ask the meeting-notes function for what (S-12). The cron secret runs the sweep and
// nothing else; the owner's JWT may ask to process one pasted note now or to re-read one note.
// Everything else is refused. index.ts supplies the work; this file only routes, so the rules
// are tested without a server.
import { CORS, json, sameSecret } from '../_shared/http.ts';
import type { RereadResult } from './reread.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HandlerDeps = {
  cronSecret: string | undefined;
  ownerOf(req: Request): Promise<string | null>;
  sweep(): Promise<Response>;
  process(owner: string, noteId: string): Promise<{ processed: number; tasks: number; failed: number }>;
  reread(owner: string, noteId: string): Promise<RereadResult>;
};

export async function handle(req: Request, deps: HandlerDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const cronHeader = req.headers.get('x-kairos-cron');
  if (cronHeader !== null) {
    if (!deps.cronSecret || !sameSecret(cronHeader, deps.cronSecret)) return json({ error: 'unauthorised' }, 401);
    return await deps.sweep();
  }

  const owner = await deps.ownerOf(req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  const body = (await req.json().catch(() => ({}))) as { process?: unknown; reread?: unknown };
  const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

  if (body.reread !== undefined) {
    if (!isId(body.reread)) return json({ error: 'reread: a meeting note id' }, 400);
    const result = await deps.reread(owner, body.reread);
    return result.ok ? json({ items: result.items, refreshed: result.refreshed }) : json({ error: result.error }, result.status);
  }
  if (!isId(body.process)) return json({ error: 'process or reread: a meeting note id' }, 400);
  return json(await deps.process(owner, body.process));
}
