// Live check for the chat (S-17): runs the real turn loop (Claude Sonnet, the S-18 tools, the chat
// store) against the LOCAL stack's seeded owner and prints each transcript, the tool calls and
// whether the expected rule held. Manual only, never in CI. From the repo root, with the local
// stack running (`npm run db:start`):
//
//   eval "$(npx supabase status -o env | grep -E '^(API_URL|SERVICE_ROLE_KEY)=')"
//   SUPABASE_URL=$API_URL SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY ANTHROPIC_API_KEY=... \
//     deno run -A supabase/functions/task-chat/live_check.ts
//
// It seeds its own tasks (two dentist tasks, a gym task, 7 tasks tagged "Work (live check)" and a
// researched boiler-service task), runs six scenarios (one taps a choice), then deletes everything it made, its chat
// messages and their change log rows included. Refuses any non-local SUPABASE_URL.
import { adminClient } from '../_shared/http.ts';
import { type AgentChange } from '../kairos-mcp/tools.ts';
import { type ChatEvent, type ModelTurn, runTurn } from './chat.ts';
import { chatDeps, chatModel } from './deps.ts';

const OWNER = 'a0000000-0000-4000-8000-000000000001'; // supabase/seed.sql
const SEED_CLIENT = 'kairos-live-check';

const url = Deno.env.get('SUPABASE_URL') ?? '';
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) {
  console.error(`Refusing to run: SUPABASE_URL must be the local stack (got "${url}").`);
  Deno.exit(2);
}
const db = adminClient();

const day = (offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const id = () => crypto.randomUUID();

// --- Seed ----------------------------------------------------------------------------------------

const tagId = id();
const research = id();
const seeded = {
  dentist: [id(), id()],
  gym: id(),
  work: Array.from({ length: 7 }, id),
  research,
};
const allTasks = [...seeded.dentist, seeded.gym, ...seeded.work, seeded.research];

async function seed() {
  const tag = await db.from('tags').insert({ id: tagId, owner_id: OWNER, name: 'Work (live check)' });
  if (tag.error) throw new Error(`seed tag: ${tag.error.message}`);
  const changes: AgentChange[] = [
    { op: 'create', task_id: seeded.dentist[0], fields: { title: 'Book dentist appointment', due_date: day(2) } },
    { op: 'create', task_id: seeded.dentist[1], fields: { title: 'Dentist: pick up x-ray results', due_date: day(4) } },
    { op: 'create', task_id: seeded.gym, fields: { title: 'Gym session', due_date: day(1) } },
    ...seeded.work.map((t, i): AgentChange => ({ op: 'create', task_id: t, fields: { title: `Quarterly report part ${i + 1}`, due_date: day(i % 3), tag_ids: [tagId] } })),
    { op: 'create', task_id: seeded.research, fields: { title: 'Umówić serwis piecyka gazowego' } },
  ];
  const applied = await db.rpc('apply_agent_changes', { p_owner: OWNER, p_client_id: SEED_CLIENT, p_client_name: 'Live check seed', p_changes: changes });
  if (applied.error) throw new Error(`seed tasks: ${applied.error.message}`);
  const run = await db.from('research_runs').insert({
    owner_id: OWNER,
    task_id: seeded.research,
    kind: 'nearby',
    status: 'done',
    finished_at: new Date().toISOString(),
    result: {
      summary: 'Three gas boiler services near Kraków Podgórze',
      options: [
        { name: 'Termo-Serwis Podgórze', rating: 4.8, reviews: 212, distanceKm: 1.2, url: 'https://example.com/termo', reason: 'Best rated, closest' },
        { name: 'Gaz-Tech Kraków', rating: 4.6, reviews: 98, distanceKm: 4.5, url: 'https://example.com/gaztech', reason: 'Fast appointments' },
        { name: 'Piecyki 24', rating: 4.9, reviews: 40, distanceKm: 9.8, url: 'https://example.com/p24', reason: 'Highest rating, fewer reviews' },
      ],
    },
  });
  if (run.error) throw new Error(`seed research: ${run.error.message}`);
}

async function cleanup() {
  // Task deletes cascade to their ai_changes, research runs and task conversations.
  await db.from('tasks').delete().eq('owner_id', OWNER).in('id', allTasks);
  await db.from('tags').delete().eq('id', tagId);
  await db.from('chat_messages').delete().eq('owner_id', OWNER).is('task_id', null);
  await db.from('agent_clients').delete().eq('owner_id', OWNER).eq('client_id', SEED_CLIENT);
}

// --- Scenarios -----------------------------------------------------------------------------------

type Expect = 'answer' | 'choices' | 'pick' | 'proposal' | 'research';
const scenarios: { message: string; taskId: string | null; expect: Expect }[] = [
  { message: "what's due this week?", taskId: null, expect: 'answer' },
  { message: 'move the dentist task to Friday', taskId: null, expect: 'choices' },
  // Taps the first option of the reply above: exactly that task moves.
  { message: '', taskId: null, expect: 'pick' },
  { message: 'push everything tagged Work to next week', taskId: null, expect: 'proposal' },
  { message: 'delete the gym task', taskId: null, expect: 'proposal' },
  { message: 'which of these is closest?', taskId: seeded.research, expect: 'research' },
];

function held(expect: Expect, end: ChatEvent): boolean {
  if (end.type !== 'message') return false;
  const r = end.reply;
  if (expect === 'answer') return !r.choices && !r.proposal && r.batch_ids.length === 0;
  if (expect === 'choices') return (r.choices?.length ?? 0) >= 2 && r.batch_ids.length === 0;
  if (expect === 'pick') return r.batch_ids.length === 1 && !r.proposal;
  if (expect === 'proposal') return r.proposal_status === 'pending' && r.batch_ids.length === 0;
  return /Termo-Serwis/i.test(r.body) && r.batch_ids.length === 0;
}

const model = chatModel(Deno.env.get('ANTHROPIC_API_KEY'));
let calls: string[] = [];
const logged: ModelTurn = async (req) => {
  const out = await model(req);
  for (const b of out.content) if (b.type === 'tool_use') calls.push(`${String(b.name)} ${JSON.stringify(b.input).slice(0, 160)}`);
  return out;
};

let failed = 0;
let lastChoices: { label: string; task_ids: string[] }[] | null = null;
try {
  await cleanup();
  await seed();
  for (const s of scenarios) {
    calls = [];
    let input = { taskId: s.taskId, message: s.message, pickedTaskIds: null as string[] | null };
    if (s.expect === 'pick') {
      const choice = lastChoices?.[0];
      if (!choice) {
        console.log('\n=== (pick) skipped: the previous reply had no choices\n  FAIL');
        failed++;
        continue;
      }
      input = { taskId: null, message: choice.label, pickedTaskIds: choice.task_ids };
    } else {
      await db.from('chat_messages').delete().eq('owner_id', OWNER).is('task_id', null);
    }
    console.log(`\n=== ${input.message}${s.taskId ? ' (inside the researched task)' : ''} — expects ${s.expect}`);
    let end: ChatEvent | null = null;
    for await (const e of runTurn(chatDeps(db, OWNER, logged), input)) {
      if (e.type === 'status') console.log(`  … ${e.text}`);
      end = e;
    }
    for (const c of calls) console.log(`  tool: ${c}`);
    if (end?.type === 'message') {
      console.log(`  Kairos: ${end.reply.body.replaceAll('\n', '\n          ')}`);
      if (end.reply.choices) console.log(`  choices: ${end.reply.choices.map((c) => c.label).join(' | ')}`);
      if (end.reply.proposal) console.log(`  proposal: ${end.reply.proposal.summary} (${end.reply.proposal_status})`);
    } else {
      console.log(`  error: ${JSON.stringify(end)}`);
    }
    lastChoices = end?.type === 'message' ? end.reply.choices : null;
    const ok = end !== null && held(s.expect, end);
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}`);
  }
} finally {
  await cleanup();
}
console.log(`\n${scenarios.length - failed}/${scenarios.length} scenarios held.`);
Deno.exit(failed === 0 ? 0 : 1);
