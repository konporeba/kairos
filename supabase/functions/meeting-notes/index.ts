// meeting-notes: action items from meetings become tasks (S-12). Two callers:
// * the meeting-notes job (pg_cron + pg_net, every 10 min): POST { sweep: true } with the
//   x-kairos-cron header. For every owner: saves new settled Wispr Flow meetings, reads up to 5
//   pending notes (Wispr or pasted) and imports their tasks, then records the run in job_runs.
// * the owner's device, with the owner's JWT:
//   - POST { process: meetingNoteId } right after a pasted note syncs: reads that one note now
//     instead of at the next sweep.
//   - POST { reread: meetingNoteId }: the meeting's items again, each marked when it is already
//     a task (reread.ts). Creates nothing; the owner picks what to add on the device.
// verify_jwt is off for this function (supabase/config.jsonc); callers are checked in
// handler.ts. Meeting text is never logged.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { adminClient, json, ownerOf } from '../_shared/http.ts';
import { createClaude } from '../_shared/claude.ts';
import { connectWispr, DEFAULT_WISPR_MCP_URL, rpcStore } from '../_shared/wispr.ts';
import { extractItems } from './extract.ts';
import { handle } from './handler.ts';
import { type ExistingTask, reread, type RereadDeps, type RereadNote, rereadItems } from './reread.ts';
import { type Connection, type NoteRow, processNotes, sweepOwner, type SweepDeps } from './sweep.ts';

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
    async ownerNames(owner) {
      const { data } = await db.from('owner_settings').select('owner_names').eq('owner_id', owner).maybeSingle();
      const names = (data as { owner_names?: unknown } | null)?.owner_names;
      return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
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

function rereadDeps(db: SupabaseClient, sweep: SweepDeps): RereadDeps {
  let claude: ReturnType<typeof createClaude> | undefined;
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  return {
    async note(owner, id) {
      const row = check(
        await db.from('meeting_notes').select(`${NOTE_COLUMNS},wispr_meeting_id`).eq('owner_id', owner).eq('id', id).maybeSingle(),
        'read meeting note',
      );
      return (row as unknown as RereadNote | null) ?? null;
    },
    connection: sweep.connection,
    wispr: sweep.wispr,
    async refresh(owner, id, text) {
      check(await db.from('meeting_notes').update(text).eq('owner_id', owner).eq('id', id), 'store the latest meeting text');
    },
    async liveTasks(owner, noteId) {
      const rows = check(
        await db.from('tasks').select('id,title,source_quote').eq('owner_id', owner).eq('meeting_note_id', noteId).is('deleted_at', null).limit(200),
        'read tasks from the meeting',
      ) as { id: string; title: string; source_quote: string | null }[];
      return rows.map((r): ExistingTask => ({ id: r.id, title: r.title, quote: r.source_quote }));
    },
    knownPeople: sweep.knownPeople,
    timeZone: sweep.timeZone,
    ownerNames: sweep.ownerNames,
    extract: (input, existing) =>
      rereadItems({ client: () => (claude ??= createClaude(Deno.env.get('ANTHROPIC_API_KEY'))) }, input, existing),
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
  let db: SupabaseClient;
  try {
    db = adminClient();
  } catch {
    return json({ error: 'server not configured' }, 500);
  }
  const d = deps(db);
  return await handle(req, {
    cronSecret: Deno.env.get('KAIROS_CRON_SECRET'),
    ownerOf: (r) => ownerOf(db, r),
    sweep: () => sweep(db),
    async process(owner, noteId) {
      const connection = await d.connection(owner).catch(() => null);
      // claim_meeting_notes takes only this owner's notes: another owner's id finds nothing.
      const result = await processNotes(d, owner, { limit: 1, ids: [noteId], ownerName: connection?.ownerName ?? null, startedAt: Date.now() });
      return { processed: result.notes, tasks: result.tasks, failed: result.failed };
    },
    reread: (owner, noteId) => reread(rereadDeps(db, d), owner, noteId),
  });
});
