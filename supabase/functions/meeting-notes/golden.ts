// Golden set for meeting extraction (S-12): runs extractItems against the live model on
// anonymised real meetings and prints how many cases got every owner class right. Manual only,
// never in CI: `npm run eval:meetings` (needs ANTHROPIC_API_KEY in the environment).
// Cases: ops/golden/meetings/*.json (committed, synthetic) and ops/golden/meetings/private/*.json
// (gitignored, real). See ops/golden/meetings/README.md.
import { createClaude } from '../_shared/claude.ts';
import { type Attendee, type ExtractedItem, extractItems } from './extract.ts';

type Expected = { title_contains: string; owner: ExtractedItem['owner']; person?: string; dueDate?: string | null };
type Case = {
  input: { title: string; meetingDate: string; attendees?: Attendee[]; summary: string; notes?: string; shared?: boolean; ownerName?: string | null };
  expected: Expected[];
};

async function cases(dir: string): Promise<[string, Case][]> {
  const found: [string, Case][] = [];
  for (const sub of [dir, `${dir}/private`]) {
    try {
      for await (const entry of Deno.readDir(sub)) {
        if (entry.isFile && entry.name.endsWith('.json')) {
          found.push([`${sub === dir ? '' : 'private/'}${entry.name}`, JSON.parse(await Deno.readTextFile(`${sub}/${entry.name}`))]);
        }
      }
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  return found.sort(([a], [b]) => a.localeCompare(b));
}

const has = (a: string, b: string) => a.toLowerCase().includes(b.toLowerCase());

const dir = Deno.args[0] ?? '../../ops/golden/meetings';
const client = createClaude(Deno.env.get('ANTHROPIC_API_KEY'));
const all = await cases(dir);
if (all.length === 0) {
  console.error(`No cases in ${dir}`);
  Deno.exit(1);
}

let ownersRight = 0;
let checks = 0;
let passed = 0;
for (const [name, c] of all) {
  let items: ExtractedItem[];
  try {
    items = (await extractItems({ client: () => client }, {
      title: c.input.title,
      meetingDate: c.input.meetingDate,
      attendees: c.input.attendees ?? [],
      summary: c.input.summary,
      notes: c.input.notes ?? '',
      knownPeople: [],
      ownerName: c.input.ownerName ?? null,
      shared: c.input.shared ?? false,
    })).items;
  } catch (error) {
    console.log(`✗ ${name}: ${error instanceof Error ? error.message : error}`);
    continue;
  }
  let caseOwners = true;
  const lines: string[] = [];
  for (const e of c.expected) {
    const got = items.find((i) => has(i.title, e.title_contains) || has(i.quote, e.title_contains));
    const owner = got?.owner === e.owner;
    const person = e.person === undefined || (got !== undefined && got.people.some((p) => has(p, e.person!) || has(e.person!, p)));
    const date = e.dueDate === undefined || got?.dueDate === e.dueDate;
    caseOwners &&= owner;
    checks += 3;
    passed += Number(owner) + Number(person) + Number(date);
    lines.push(
      `    ${got ? '·' : '✗ missing'} "${e.title_contains}": owner ${owner ? 'ok' : `✗ (${got?.owner ?? '—'} ≠ ${e.owner})`}` +
        (e.person === undefined ? '' : `, person ${person ? 'ok' : `✗ (${got?.people.join(' / ') || '—'})`}`) +
        (e.dueDate === undefined ? '' : `, date ${date ? 'ok' : `✗ (${got?.dueDate ?? '—'} ≠ ${e.dueDate})`}`),
    );
  }
  const extra = items.filter((i) => !c.expected.some((e) => has(i.title, e.title_contains) || has(i.quote, e.title_contains)));
  if (caseOwners) ownersRight++;
  console.log(`${caseOwners ? '✓' : '✗'} ${name}`);
  for (const line of lines) console.log(line);
  for (const i of extra) console.log(`    + extra: "${i.title}" (${i.owner}${i.people.length ? `: ${i.people.join(', ')}` : ''})`);
}

console.log(`\nEvery owner class right: ${ownersRight} of ${all.length} cases. Checks passed: ${passed} of ${checks}.`);
