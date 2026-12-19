// The ai-preview rules, free of I/O: what Jev would decide for text the owner is still typing.
// Read-only: nothing is saved. The device shows the answer as chips under the capture bar;
// after saving, ai-sort decides again for real (and the owner's removed chips hold it back).
import { type JevRequest, type Named, buildJevRequest, parseJevAnswers } from '../_shared/jev.ts';
import { band, type Bands } from '../ai-sort/sort.ts';

export type PreviewInput = {
  title: string;
  rawInput: string;
  dueDate: string | null;
  /** Fields the owner already chose in the text or the screen; Jev is not asked about them. */
  ownerSet: string[];
};

export type PreviewKind = 'applied' | 'suggested';
export type Preview = {
  model: string | null;
  list?: { id: string | null; confidence: number; kind: PreviewKind };
  tags: { id: string; probability: number; kind: PreviewKind }[];
  important?: { value: boolean; confidence: number; kind: PreviewKind };
  urgent?: { value: boolean; confidence: number; kind: PreviewKind };
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 500;

/** The request body, checked; null when it is not one this function answers. */
export function readInput(body: unknown): PreviewInput | null {
  const b = body as Partial<Record<keyof PreviewInput, unknown>> | null;
  if (!b || typeof b.title !== 'string' || typeof b.rawInput !== 'string') return null;
  const title = b.title.trim();
  if (title.length < 3 || title.length > MAX_TEXT || b.rawInput.length > MAX_TEXT) return null;
  const dueDate = typeof b.dueDate === 'string' && DATE.test(b.dueDate) ? b.dueDate : null;
  const ownerSet = Array.isArray(b.ownerSet) ? b.ownerSet.filter((f): f is string => typeof f === 'string') : [];
  return { title, rawInput: b.rawInput, dueDate, ownerSet };
}

export type PreviewDeps = {
  context(owner: string): Promise<{ lists: Named[]; tags: Named[]; bands: Bands; timeZone?: string }>;
  jev(body: JevRequest['body']): Promise<unknown>;
  today(timeZone?: string): string;
};

/** Jev's answer for unsaved text, by confidence band; below the suggest band is left out. */
export async function previewFor(deps: PreviewDeps, owner: string, input: PreviewInput): Promise<Preview> {
  const ctx = await deps.context(owner);
  const asks = (field: string) => !input.ownerSet.includes(field);
  const request = buildJevRequest(
    { title: input.title, rawInput: input.rawInput, dueDate: input.dueDate },
    ctx.lists,
    ctx.tags,
    deps.today(ctx.timeZone),
    { list: asks('list_id'), tags: asks('tag_ids'), important: asks('important'), urgent: asks('urgent') },
  );
  const out: Preview = { model: null, tags: [] };
  if (!request) return out;
  const jev = parseJevAnswers(await deps.jev(request.body), request);
  out.model = jev.model;

  if (jev.list) {
    const kind = band(jev.list.confidence, ctx.bands.list);
    // Inbox is where a task already goes: no chip for it.
    if (kind && jev.list.value !== null) out.list = { id: jev.list.value, confidence: jev.list.confidence, kind };
  }
  for (const t of jev.tags ?? []) {
    const kind = band(t.probability, ctx.bands.tags);
    if (kind) out.tags.push({ id: t.id, probability: t.probability, kind });
  }
  out.tags.sort((a, b) => b.probability - a.probability);
  for (const field of ['important', 'urgent'] as const) {
    const answer = jev[field];
    if (!answer) continue;
    const kind = band(answer.confidence, ctx.bands[field]);
    // Only a "yes" is worth a chip: "not important" is what an unmarked task already is.
    if (kind && answer.value === true) out[field] = { value: true, confidence: answer.confidence, kind };
  }
  return out;
}
