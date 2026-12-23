// Read-only server lookups for the AI screens that are not part of offline sync: the
// confidence bars and how learning moved them (S-04 phase 3). Online only; a failure just
// leaves that part of the screen out.
import type { AiPreview, PreviewRequest } from '@/lib/ai-preview';
import type { CalendarReading } from '@/lib/calendar-import';
import { supabase } from '@/lib/supabase';

const PREVIEW_TIMEOUT_MS = 8_000;

/** The AI's guess for text still being typed; null on any failure (the bar just shows no chips). */
export async function fetchPreview(request: PreviewRequest, signal: AbortSignal): Promise<AiPreview | null> {
  try {
    const { data, error } = await supabase.functions.invoke<AiPreview>('ai-preview', {
      body: request,
      signal,
      timeout: PREVIEW_TIMEOUT_MS,
    });
    if (error || !data || !Array.isArray(data.tags)) return null;
    return data;
  } catch {
    return null;
  }
}

export type AiBar = { group: string; autoAt: number; suggestAt: number };
export type AiBarMove = { id: string; group: string; before: number; after: number; reason: string; at: string };
export type AiLearning = { bars: AiBar[]; moves: AiBarMove[] };

const GROUP_LABELS: Record<string, string> = {
  list: 'List',
  tags: 'Tags',
  important: 'Importance',
  urgent: 'Urgency',
};

/** The groups whose bars learning moves, in screen order. */
export const LEARNED_GROUPS = Object.keys(GROUP_LABELS);

/** S-16: the merge bar moves too (shown in its moves), but a merge is only ever suggested. */
const OTHER_LABELS: Record<string, string> = { merge: 'Duplicates' };

export function groupLabel(group: string): string {
  return GROUP_LABELS[group] ?? OTHER_LABELS[group] ?? group;
}

/** Default bars for groups without a stored row (the server's defaults). */
export const DEFAULT_BAR = { autoAt: 0.9, suggestAt: 0.67 };

export async function fetchAiLearning(): Promise<AiLearning | null> {
  try {
    const [bars, moves] = await Promise.all([
      supabase.from('ai_thresholds').select('field_group, auto_at, suggest_at'),
      supabase
        .from('ai_threshold_changes')
        .select('id, field_group, auto_before, auto_after, reason, created_at')
        .order('created_at', { ascending: false })
        .limit(10),
    ]);
    if (bars.error || moves.error) return null;
    const stored = new Map((bars.data ?? []).map((r) => [r.field_group as string, r]));
    return {
      bars: LEARNED_GROUPS.map((group) => {
        const row = stored.get(group);
        return {
          group,
          autoAt: row ? Number(row.auto_at) : DEFAULT_BAR.autoAt,
          suggestAt: row ? Number(row.suggest_at) : DEFAULT_BAR.suggestAt,
        };
      }),
      moves: (moves.data ?? []).map((r) => ({
        id: r.id as string,
        group: r.field_group as string,
        before: Number(r.auto_before),
        after: Number(r.auto_after),
        reason: r.reason as string,
        at: r.created_at as string,
      })),
    };
  } catch {
    return null;
  }
}

const READ_CALENDAR_TIMEOUT_MS = 60_000;

/**
 * Sends a compressed calendar image to the read-calendar function. The image is not stored.
 * Null when it couldn't be read (offline, no key, provider down, bad reply).
 */
export async function readCalendar(body: {
  image: string;
  mediaType: 'image/jpeg';
  date: string;
}): Promise<CalendarReading | null> {
  try {
    const { data, error } = await supabase.functions.invoke<CalendarReading>('read-calendar', {
      body,
      timeout: READ_CALENDAR_TIMEOUT_MS,
    });
    if (error || !data || !Array.isArray(data.meetings)) return null;
    return data;
  } catch {
    return null;
  }
}

const BREAKDOWN_TIMEOUT_MS = 20_000;

/** Claude's proposed next steps for a task (S-21); empty when it had none to offer. */
export type BreakdownProposal = { model: string; steps: { title: string }[] };

/** Asks the task-breakdown function for steps. Null when it couldn't (offline, no key, provider down, bad reply). */
export async function fetchBreakdown(taskId: string): Promise<BreakdownProposal | null> {
  try {
    const { data, error } = await supabase.functions.invoke<BreakdownProposal>('task-breakdown', {
      body: { taskId },
      timeout: BREAKDOWN_TIMEOUT_MS,
    });
    if (error || !data || typeof data.model !== 'string' || !Array.isArray(data.steps)) return null;
    return { model: data.model, steps: data.steps.filter((s) => typeof s?.title === 'string') };
  } catch {
    return null;
  }
}

/**
 * Saves edited steps as subtasks (public.save_breakdown): logged as one AI batch when `model`
 * is given, the owner's own steps when it is null. Resolves with the new tasks' ids (for Undo);
 * throws when the save failed (the editor keeps the text). Online only; sync afterwards to see
 * the steps.
 */
export async function saveBreakdown(taskId: string, steps: { title: string; dueDate: string | null }[], model: string | null): Promise<string[]> {
  const { data, error } = await supabase.rpc('save_breakdown', {
    p_task: taskId,
    p_steps: steps.map((s) => (s.dueDate ? { title: s.title, due_date: s.dueDate } : { title: s.title })),
    p_model: model,
  });
  if (error || !Array.isArray(data)) throw new Error(error?.message ?? 'save_breakdown returned no ids');
  return data.filter((id): id is string => typeof id === 'string');
}

// --- Research (S-28, S-29) -----------------------------------------------------------------------
// A run is a server row (public.research_runs): start_research queues it, the task-research
// function fills it, the task screen reads it. Not synced: research needs a connection.

export type ResearchKind = 'nearby' | 'products' | 'topic';
export const RESEARCH_KINDS: readonly ResearchKind[] = ['nearby', 'products', 'topic'];

export type NearbyOption = {
  /** Its position in the stored list: what chosen_index refers to. */
  index: number;
  name: string;
  rating?: number;
  reviews?: number;
  distanceKm?: number;
  phone?: string;
  address?: string;
  url: string;
  reason: string;
};
export type ProductOption = {
  /** Its position in the stored list: what chosen_index refers to. */
  index: number;
  name: string;
  price: number;
  currency: string;
  shop: string;
  url: string;
  otherShops: { shop: string; price: number; url: string }[];
  reviewSummary?: string;
  reason: string;
};
type ResultCommon = { summary: string; shortfall?: string };

/**
 * A run's result, by kind. Mirrored by the task-research function's schemas
 * (supabase/functions/task-research), which save it; the shape is in the migration
 * 20270111090000_research.sql.
 */
export type ResearchResult =
  | (ResultCommon & { kind: 'nearby'; options: NearbyOption[] })
  | (ResultCommon & { kind: 'products'; options: ProductOption[] })
  | (ResultCommon & { kind: 'topic'; writeUp: string; sources: { title: string; url: string }[] });

export type ResearchRun = {
  id: string;
  taskId: string;
  kind: ResearchKind;
  query: string | null;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  /** Null until done, or when the stored result can't be read. */
  result: ResearchResult | null;
  model: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** The picked option (0-based), on a done nearby or products run. */
  chosenIndex: number | null;
};

/** At most 3 places and 5 products are shown (the function keeps to this too). */
export const MAX_OPTIONS: Record<'nearby' | 'products', number> = { nearby: 3, products: 5 };

/** Whether text is an http(s) URL: only those are shown as links. */
export function isWebUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function nearbyOption(o: Record<string, unknown>, index: number): NearbyOption | null {
  const name = text(o.name);
  const reason = text(o.reason);
  if (!name || !reason || !isWebUrl(o.url)) return null;
  return {
    index,
    name,
    reason,
    url: o.url,
    rating: num(o.rating),
    reviews: num(o.reviews),
    distanceKm: num(o.distanceKm),
    phone: text(o.phone),
    address: text(o.address),
  };
}

function productOption(o: Record<string, unknown>, index: number): ProductOption | null {
  const name = text(o.name);
  const shop = text(o.shop);
  const reason = text(o.reason);
  const price = num(o.price);
  if (!name || !shop || !reason || price === undefined || !isWebUrl(o.url)) return null;
  const others = Array.isArray(o.otherShops) ? (o.otherShops as Record<string, unknown>[]) : [];
  return {
    index,
    name,
    shop,
    reason,
    price,
    currency: text(o.currency) ?? '',
    url: o.url,
    reviewSummary: text(o.reviewSummary),
    otherShops: others
      .filter((s) => s && text(s.shop) && num(s.price) !== undefined && isWebUrl(s.url))
      .slice(0, 2)
      .map((s) => ({ shop: text(s.shop)!, price: num(s.price)!, url: s.url as string })),
  };
}

const objects = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null) : [];

/** Each stored option read with its position; non-objects read as nothing. */
function optionsOf<T>(value: unknown[], read: (o: Record<string, unknown>, index: number) => T | null, max: number): T[] {
  return value
    .map((o, i) => (typeof o === 'object' && o !== null ? read(o as Record<string, unknown>, i) : null))
    .filter((o): o is T => o !== null)
    .slice(0, max);
}

/**
 * A stored result read defensively: options without a name, reason or http(s) link are left out,
 * and counts are capped; each keeps its stored position (`index`), which a pick refers to. Null
 * when it isn't a result of that kind at all.
 */
export function researchResultOf(kind: ResearchKind, value: unknown): ResearchResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  const common: ResultCommon = { summary: text(r.summary) ?? '', ...(text(r.shortfall) ? { shortfall: text(r.shortfall) } : {}) };
  if (kind === 'topic') {
    const writeUp = text(r.writeUp);
    if (!writeUp) return null;
    const sources = objects(r.sources)
      .filter((s) => isWebUrl(s.url))
      .map((s) => ({ title: text(s.title) ?? (s.url as string), url: s.url as string }));
    return { kind, ...common, writeUp, sources };
  }
  if (!Array.isArray(r.options)) return null;
  if (kind === 'nearby') {
    return { kind, ...common, options: optionsOf(r.options, nearbyOption, MAX_OPTIONS.nearby) };
  }
  return { kind, ...common, options: optionsOf(r.options, productOption, MAX_OPTIONS.products) };
}

const RUN_COLUMNS = 'id, task_id, kind, query, status, error, result, model, created_at, finished_at, chosen_index';

function researchRunOf(row: Record<string, unknown>): ResearchRun | null {
  const kind = row.kind as ResearchKind;
  if (!RESEARCH_KINDS.includes(kind)) return null;
  return {
    id: row.id as string,
    taskId: row.task_id as string,
    kind,
    query: (row.query as string | null) ?? null,
    status: row.status as ResearchRun['status'],
    error: (row.error as string | null) ?? null,
    result: row.result == null ? null : researchResultOf(kind, row.result),
    model: (row.model as string | null) ?? null,
    createdAt: row.created_at as string,
    finishedAt: (row.finished_at as string | null) ?? null,
    chosenIndex: typeof row.chosen_index === 'number' ? row.chosen_index : null,
  };
}

/** Errors start_research explains to the owner in its message (no home area, already running, daily cap, long hint). */
const SHOWN_START_ERRORS = new Set(['22023', '55000', '54000']);

/** Why research couldn't start, worded for the owner. */
export class ResearchStartError extends Error {}

/**
 * Queues a research run on a task (public.start_research) and resolves with its id. Throws a
 * ResearchStartError whose message the screen shows: the server's own for the rules it checks,
 * else a generic one (offline, server down).
 */
export async function startResearch(taskId: string, kind: ResearchKind, query?: string): Promise<string> {
  let reply: { data: unknown; error: { code?: string; message: string } | null };
  try {
    reply = await supabase.rpc('start_research', { p_task: taskId, p_kind: kind, p_query: query?.trim() || null });
  } catch {
    throw new ResearchStartError("Couldn't start research. Check your connection and try again.");
  }
  const { data, error } = reply;
  if (error) {
    throw new ResearchStartError(error.code && SHOWN_START_ERRORS.has(error.code) ? error.message : "Couldn't start research. Try again.");
  }
  if (typeof data !== 'string') throw new ResearchStartError("Couldn't start research. Try again.");
  return data;
}

/** The function waits for the research itself (bounded to about 2 minutes on the server). */
const RUN_RESEARCH_TIMEOUT_MS = 150_000;

/**
 * Asks the task-research function to do a queued run now. Fire and forget: any failure is
 * swallowed, because the research sweep picks up the run within 5 minutes.
 */
export async function runResearch(runId: string): Promise<void> {
  try {
    await supabase.functions.invoke('task-research', { body: { runId }, timeout: RUN_RESEARCH_TIMEOUT_MS });
  } catch {
    // The sweep catches up.
  }
}

/** A task's research runs, newest first; null when they couldn't be read (offline, server down). */
export async function researchRuns(taskId: string): Promise<ResearchRun[] | null> {
  try {
    const { data, error } = await supabase
      .from('research_runs')
      .select(RUN_COLUMNS)
      .eq('task_id', taskId)
      .order('created_at', { ascending: false });
    if (error || !Array.isArray(data)) return null;
    return (data as Record<string, unknown>[]).map(researchRunOf).filter((r) => r !== null);
  } catch {
    return null;
  }
}

/** Pins option `index` of a done run on its task, or with null unpins it. Throws when it couldn't save. */
export async function chooseResearchOption(runId: string, index: number | null): Promise<void> {
  const { error } = await supabase.rpc('choose_research_option', { p_run: runId, p_index: index });
  if (error) throw new Error(error.message);
}
