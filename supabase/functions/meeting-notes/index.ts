// meeting-notes: action items from meetings become tasks (S-12). Two callers:
// * the meeting-notes job (pg_cron + pg_net, every 10 min): POST { sweep: true } with the
//   x-kairos-cron header. For every owner: saves new settled Wispr Flow meetings, reads up to 5
//   pending notes (Wispr or pasted) and imports their tasks, then records the run in job_runs.
// * the owner's device: POST { process: meetingNoteId } with the owner's JWT, right after a
//   pasted note syncs (phase 4). Reads that one note now instead of at the next sweep.
// ({ reread } comes in phase 4.) verify_jwt is off for this function (supabase/config.jsonc);
// callers are checked here. Meeting text is never logged.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, CORS, json, ownerOf, sameSecret } from '../_shared/http.ts';
import { createClaude } from '../_shared/claude.ts';
import { connectWispr, DEFAULT_WISPR_MCP_URL, rpcStore } from '../_shared/wispr.ts';
import { extractItems } from './extract.ts';
import { type Connection, type NoteRow, processNotes, sweepOwner, type SweepDeps } from './sweep.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_COLUMNS = 'id,origin,shared,title,started_at,attendees,summary,notes';

function deps(db: SupabaseClient): SweepDeps {
  let claude: ReturnType<typeof createClaude> | undefined;
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  return {
    now: () => new Date(),
    async connection(owner) {
      const row = check(
        await db.from('wispr_connections').select('status,connected_at,checked_through,owner_name,failures').eq('owner_id', owner).maybeSingle(),
        'read Wispr connection',
      ) as { status: Connection['status']; connected_at: string; checked_through: string | null; owner_name: string | null; failures: number } | null;
      return row && {
        status: row.status,
        connectedAt: row.connected_at,
        checkedThrough: row.checked_through,
        ownerName: row.owner_name,
        failures: row.failures,
      };
    },
    wispr: (owner) => connectWispr({ fetch, store: rpcStore(db), mcpUrl: Deno.env.get('WISPR_MCP_URL') || DEFAULT_WISPR_MCP_URL }, owner),
    async ledgered(owner, ids) {
      const rows = check(
        await db.from('meeting_notes').select('wispr_meeting_id').eq('owner_id', owner).in('wispr_meeting_id', ids),
        'read saved meetings',
      ) as { wispr_meeting_id: string }[];
      return new Set(rows.map((r) => r.wispr_meeting_id));
    },
    async ledger(owner, note) {
      check(
        await db.from('meeting_notes').upsert(
          { ...note, owner_id: owner, origin: 'wispr' },
          { onConflict: 'owner_id,wispr_meeting_id', ignoreDuplicates: true },
        ),
        'save meeting note',
      );
    },
    async checked(owner, through, ownerName) {
      check(await db.rpc('wispr_checked', { p_owner: owner, p_through: through, p_owner_name: ownerName }), 'record Wispr check');
    },
    async checkFailed(owner, error) {
      return Number(check(await db.rpc('wispr_check_failed', { p_owner: owner, p_error: error }), 'record Wispr failure') ?? 1);
    },
    async claim(owner, limit, ids) {
      const result = await db.rpc('claim_meeting_notes', { p_owner: owner, p_limit: limit, p_ids: ids ?? null }).select(NOTE_COLUMNS);
      return check(result, 'claim meeting notes') as unknown as NoteRow[];
    },
    async knownPeople(owner) {
      const rows = check(
        await db.from('tasks').select('waiting_for').eq('owner_id', owner).not('waiting_for', 'is', null).is('deleted_at', null)
          .order('updated_at', { ascending: false }).limit(500),
        'read waiting-for people',
      ) as { waiting_for: string }[];
      return [...new Set(rows.map((r) => r.waiting_for))];
    },
    async timeZone(owner) {
      const { data } = await db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle();
      return (data as { time_zone?: string } | null)?.time_zone ?? undefined;
    },
    extract: (input) =>
      extractItems({
        client: () => (claude ??= createClaude(Deno.env.get('ANTHROPIC_API_KEY'))),
      }, input),
    async importTasks(owner, noteId, items, model) {
      const data = check(
        await db.rpc('import_meeting_tasks', { p_owner: owner, p_meeting_note: noteId, p_items: items, p_model: model }),
        'import meeting tasks',
      );
      return Number(data ?? 0);
    },
    async fail(owner, noteId, error) {
      return check(await db.rpc('fail_meeting_note', { p_owner: owner, p_meeting_note: noteId, p_error: error }), 'record failed read') === true;
    },
  };
}

async function sweep(db: SupabaseClient): Promise<Response> {
  const { data, error } = await db.auth.admin.listUsers({ perPage: 50 });
  if (error) return json({ error: 'could not list owners' }, 500);
  const d = deps(db);
  const results = [];
  for (const user of data.users) {
    const startedAt = new Date().toISOString();
    let run: { status: 'ok' | 'failed'; detail: string };
    try {
      run = await sweepOwner(d, user.id);
    } catch (error) {
      // A crash is a failed run with its reason, not a silent gap in job_runs.
      run = { status: 'failed', detail: `Sweep failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500) };
    }
    const { error: logError } = await db.from('job_runs').insert({
      owner_id: user.id,
      job_name: 'meeting-notes',
      status: run.status,
      detail: run.detail,
      started_at: startedAt,
    });
    if (logError) console.error('meeting-notes: could not record the run', logError.message);
    results.push(run.status);
  }
  return json({ owners: results.length, results });
}

// A stray rejection must not kill the worker mid-run (notes would stay claimed for 3 minutes).
globalThis.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  console.error('meeting-notes: unhandled rejection', event.reason instanceof Error ? event.reason.message : event.reason);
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

  const body = (await req.json().catch(() => ({}))) as { process?: unknown; sweep?: unknown };

  const cronHeader = req.headers.get('x-kairos-cron');
  if (cronHeader !== null) {
    const expected = Deno.env.get('KAIROS_CRON_SECRET');
    if (!expected || !sameSecret(cronHeader, expected)) return json({ error: 'unauthorised' }, 401);
    return await sweep(db);
  }

  const owner = await ownerOf(db, req);
  if (!owner) return json({ error: 'unauthorised' }, 401);

  if (typeof body.process !== 'string' || !UUID.test(body.process)) return json({ error: 'process: a meeting note id' }, 400);
  const d = deps(db);
  const connection = await d.connection(owner).catch(() => null);
  // claim_meeting_notes takes only this owner's notes: another owner's id finds nothing.
  const result = await processNotes(d, owner, { limit: 1, ids: [body.process], ownerName: connection?.ownerName ?? null, startedAt: Date.now() });
  return json({ processed: result.notes, tasks: result.tasks, failed: result.failed });
});
