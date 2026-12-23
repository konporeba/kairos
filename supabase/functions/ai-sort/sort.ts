// The ai-sort rules, kept free of I/O so they can be tested with fake providers.
//
// For each claimed task: ask Jev about the fields the owner left empty and Claude for a title
// fix and keywords (in parallel), turn the answers into decisions by confidence band, write
// them through public.apply_ai_sort (which logs every change for undo and never overrides the
// owner), then mark the task sorted. A provider failure writes nothing and leaves the task for
// the sweep to retry.
//
// S-16: on a task's first sort, a third parallel step looks for an open task that is the same
// item (a pg_trgm shortlist, then Claude) and logs a merge suggestion. It never fails the sort.
import { type JevRequest, type JevResult, type Named, buildJevRequest, parseJevAnswers } from '../_shared/jev.ts';
import type { DuplicateInput, DuplicateResult, TidyInput, TidyResult } from '../_shared/claude.ts';

export type AiField = 'title' | 'list_id' | 'tag_ids' | 'important' | 'urgent' | 'keywords' | 'research_hint';
export type FieldGroup = 'list' | 'tags' | 'important' | 'urgent' | 'title' | 'keywords';

export type TaskRow = {
  id: string;
  title: string;
  raw_input: string;
  /** The owner's notes (S-15): read as context, never written. */
  notes?: string | null;
  due_date: string | null;
  list_id: string | null;
  tag_ids: string[];
  important: boolean | null;
  urgent: boolean | null;
  keywords: string[];
  /** S-28: the research suggestion, its dismissal and completion (no hint on a done task). */
  research_hint?: string | null;
  research_dismissed_at?: string | null;
  completed_at?: string | null;
  /** S-16: only a top-level task outside a repeat series, on its first sort, is checked for a duplicate. */
  parent_id?: string | null;
  repeat_of?: string | null;
  ai_sorted_at?: string | null;
  field_source: Record<string, string>;
  field_edited_at: Record<string, string>;
};

export type Band = { autoAt: number; suggestAt: number };
export type Bands = Record<FieldGroup, Band>;
export const DEFAULT_BAND: Band = { autoAt: 0.9, suggestAt: 0.67 };

export type Decision = {
  field: AiField;
  kind: 'applied' | 'suggested';
  value: unknown;
  confidence: number | null;
  model: string;
};

export function bandsFrom(rows: { field_group: string; auto_at: number | string; suggest_at: number | string }[]): Bands {
  const bands = {} as Bands;
  for (const group of ['list', 'tags', 'important', 'urgent', 'title', 'keywords'] as FieldGroup[]) {
    bands[group] = { ...DEFAULT_BAND };
  }
  for (const row of rows) {
    if (row.field_group in bands) {
      bands[row.field_group as FieldGroup] = { autoAt: Number(row.auto_at), suggestAt: Number(row.suggest_at) };
    }
  }
  return bands;
}

/** S-16: a merge is only ever suggested, at or above the 'merge' group's suggest_at. */
export const DEFAULT_MERGE_AT = 0.8;

export function mergeAtFrom(rows: { field_group: string; suggest_at: number | string }[]): number {
  const row = rows.find((r) => r.field_group === 'merge');
  return row ? Number(row.suggest_at) : DEFAULT_MERGE_AT;
}

/** 'applied' at or above auto_at, 'suggested' at or above suggest_at, otherwise nothing. */
export function band(confidence: number, b: Band): 'applied' | 'suggested' | null {
  if (confidence >= b.autoAt) return 'applied';
  if (confidence >= b.suggestAt) return 'suggested';
  return null;
}

export function ownerSet(task: TaskRow, field: AiField): boolean {
  return task.field_source?.[field] === 'owner';
}

function sameInstant(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const ta = Date.parse(a);
  return Number.isFinite(ta) && ta === Date.parse(b);
}

/** The owner decision: the AI may fix a title only while it is exactly as captured. */
export function titleUntouched(task: TaskRow): boolean {
  if (task.field_source?.title !== 'owner') return true; // never set by the owner, or last set by the AI
  return sameInstant(task.field_edited_at?.title, task.field_edited_at?.captured_at);
}

/** A correction, not a rewrite: non-empty and about the same length as before. */
export function isTitleFix(before: string, after: string): boolean {
  const a = after.trim();
  if (a.length === 0 || a === before.trim()) return false;
  const b = before.trim().length;
  return a.length >= Math.floor(b * 0.6) && a.length <= Math.ceil(b * 1.4) + 3;
}

function keywordSet(words: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    const word = w.trim();
    if (word.length === 0 || word.length > 40 || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
  }
  return out.slice(0, 5);
}

function sameSet(a: string[], b: string[]): boolean {
  const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
  const sa = lower(a);
  const sb = lower(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

/** Turns the providers' answers into decisions for public.apply_ai_sort. */
export function decide(task: TaskRow, jev: JevResult | null, tidy: TidyResult | null, bands: Bands): Decision[] {
  const out: Decision[] = [];

  if (jev) {
    const pick = (field: 'list_id' | 'important' | 'urgent', group: FieldGroup, answer: { value: unknown; confidence: number } | undefined) => {
      if (!answer || ownerSet(task, field)) return;
      // The AI only ever marks important/urgent as yes. A stored false is an explicit "not
      // urgent" that beats the due-date rule (src/lib/priority.ts quadrantOf), so an AI "no"
      // would stop an overdue task from ever turning urgent. Null already means "by due date".
      if (field !== 'list_id' && answer.value !== true) return;
      const kind = band(answer.confidence, bands[group]);
      if (kind && answer.value !== task[field]) {
        out.push({ field, kind, value: answer.value, confidence: answer.confidence, model: jev.model });
      }
    };
    pick('list_id', 'list', jev.list);
    pick('important', 'important', jev.important);
    pick('urgent', 'urgent', jev.urgent);

    if (jev.tags && !ownerSet(task, 'tag_ids')) {
      const current = task.tag_ids ?? [];
      const fresh = jev.tags.filter((t) => !current.includes(t.id));
      const auto = fresh.filter((t) => band(t.probability, bands.tags) === 'applied');
      const maybe = fresh.filter((t) => band(t.probability, bands.tags) === 'suggested');
      const min = (ts: { probability: number }[]) => Math.min(...ts.map((t) => t.probability));
      const withAuto = [...current, ...auto.map((t) => t.id)];
      if (auto.length > 0) {
        out.push({ field: 'tag_ids', kind: 'applied', value: withAuto, confidence: min(auto), model: jev.model });
      }
      if (maybe.length > 0) {
        out.push({
          field: 'tag_ids',
          kind: 'suggested',
          value: [...withAuto, ...maybe.map((t) => t.id)],
          confidence: min(maybe),
          model: jev.model,
        });
      }
    }
  }

  if (tidy) {
    if (tidy.title !== null && titleUntouched(task) && isTitleFix(task.title, tidy.title)) {
      out.push({ field: 'title', kind: 'applied', value: tidy.title.trim(), confidence: null, model: tidy.model });
    }
    const keywords = keywordSet(tidy.keywords);
    if (!ownerSet(task, 'keywords') && keywords.length > 0 && !sameSet(keywords, task.keywords ?? [])) {
      out.push({ field: 'keywords', kind: 'applied', value: keywords, confidence: null, model: tidy.model });
    }
    if (tidy.research !== null && mayHint(task)) {
      out.push({ field: 'research_hint', kind: 'applied', value: tidy.research, confidence: null, model: tidy.model });
    }
  }
  return out;
}

/**
 * S-28: a research hint goes only on an open task with none yet, whose suggestion the owner has
 * not dismissed or cleared (an Undo leaves the field the owner's). The server checks this too.
 */
export function mayHint(task: TaskRow): boolean {
  return (
    (task.research_hint ?? null) === null &&
    (task.research_dismissed_at ?? null) === null &&
    (task.completed_at ?? null) === null &&
    !ownerSet(task, 'research_hint')
  );
}

/** S-16: a new top-level task outside a repeat series, sorted for the first time (not a re-sort). */
export function mayCheckDuplicate(task: TaskRow, force: boolean): boolean {
  return (
    !force &&
    (task.ai_sorted_at ?? null) === null &&
    (task.parent_id ?? null) === null &&
    (task.repeat_of ?? null) === null &&
    (task.completed_at ?? null) === null
  );
}

export type MergeCandidate = { id: string; title: string; notes_head: string | null; due_date: string | null };

export type SortDeps = {
  claim(owner: string, ids: string[] | null, force: boolean, limit: number): Promise<TaskRow[]>;
  context(owner: string): Promise<{ lists: Named[]; tags: Named[]; bands: Bands; timeZone?: string; mergeAt?: number }>;
  jev(body: JevRequest['body']): Promise<unknown>;
  tidy(input: TidyInput): Promise<TidyResult>;
  apply(owner: string, taskId: string, decisions: Decision[], batch: string): Promise<void>;
  finish(owner: string, taskId: string, ok: boolean): Promise<void>;
  /** Gives back claims the run never started (no attempt used). */
  release(owner: string, taskIds: string[]): Promise<void>;
  today(timeZone?: string): string;
  newId(): string;
  /** S-16: open tasks that look like this one; without these three, no duplicate check runs. */
  candidates?(owner: string, taskId: string): Promise<MergeCandidate[]>;
  matchDuplicate?(input: DuplicateInput): Promise<DuplicateResult>;
  suggestMerge?(owner: string, taskId: string, into: string, confidence: number, model: string): Promise<void>;
  /** Where a failure that must not fail the sort is reported; console.warn by default. */
  warn?(message: string): void;
  /** Milliseconds now; tests pass a fake clock. */
  now?(): number;
};

export type SortReport = { claimed: number; sorted: number; failed: number; released: number; errors: string[] };

/** A run stops starting new tasks after this, well inside the 150 s wall clock (review F4). */
export const RUN_DEADLINE_MS = 100_000;

type Context = Awaited<ReturnType<SortDeps['context']>>;

/**
 * S-16: the open task that is the same item as this one, at or above the merge bar, or null.
 * Never throws: a failure is reported and the sort goes on without it.
 */
async function findDuplicate(deps: SortDeps, owner: string, task: TaskRow, ctx: Context): Promise<DuplicateResult | null> {
  if (!deps.candidates || !deps.matchDuplicate || !deps.suggestMerge) return null;
  try {
    const shortlist = await deps.candidates(owner, task.id);
    if (shortlist.length === 0) return null;
    const result = await deps.matchDuplicate({
      task: { title: task.title, rawInput: task.raw_input, notes: task.notes },
      candidates: shortlist.map((c) => ({ id: c.id, title: c.title, notes: c.notes_head, dueDate: c.due_date })),
    });
    // Only a task from the shortlist: never one Claude made up or the task itself.
    if (!result.into || result.into === task.id || !shortlist.some((c) => c.id === result.into)) return null;
    return result.confidence >= (ctx.mergeAt ?? DEFAULT_MERGE_AT) ? result : null;
  } catch (error) {
    (deps.warn ?? console.warn)(`duplicate check failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** Sorts one task. Throws (after releasing the claim as failed) when a provider or the write fails. */
async function sortOne(deps: SortDeps, owner: string, task: TaskRow, ctx: Context, force: boolean) {
  try {
    const request = buildJevRequest(
      { title: task.title, rawInput: task.raw_input, dueDate: task.due_date, notes: task.notes },
      ctx.lists,
      ctx.tags,
      deps.today(ctx.timeZone),
      {
        list: !ownerSet(task, 'list_id'),
        tags: !ownerSet(task, 'tag_ids'),
        important: !ownerSet(task, 'important'),
        urgent: !ownerSet(task, 'urgent'),
      },
    );
    const fixTitle = titleUntouched(task);
    // Async wrappers: a provider that throws synchronously (e.g. a missing key) must reject,
    // never leave the other request's failure unhandled (that would kill the worker).
    const [jev, tidy, duplicate] = await Promise.all([
      (async () => (request ? parseJevAnswers(await deps.jev(request.body), request) : null))(),
      (async () =>
        fixTitle || !ownerSet(task, 'keywords') || mayHint(task)
          ? await deps.tidy({ title: task.title, rawInput: task.raw_input, fixTitle, notes: task.notes })
          : null)(),
      mayCheckDuplicate(task, force) ? findDuplicate(deps, owner, task, ctx) : Promise.resolve(null),
    ]);
    const decisions = decide(task, jev, tidy, ctx.bands);
    if (decisions.length > 0) await deps.apply(owner, task.id, decisions, deps.newId());
    if (duplicate?.into) {
      // The other task may have closed meanwhile (the server refuses then): never fail the sort.
      await deps.suggestMerge!(owner, task.id, duplicate.into, duplicate.confidence, duplicate.model).catch((error) =>
        (deps.warn ?? console.warn)(`merge suggestion not saved: ${error instanceof Error ? error.message : String(error)}`)
      );
    }
    await deps.finish(owner, task.id, true);
  } catch (error) {
    await deps.finish(owner, task.id, false).catch(() => undefined);
    throw error;
  }
}

/** Claims and sorts tasks of one owner, a few at a time. Never throws for a single task's failure. */
export async function sortOwnerTasks(
  deps: SortDeps,
  owner: string,
  {
    ids = null,
    force = false,
    limit = 20,
    concurrency = 4,
    deadlineMs = RUN_DEADLINE_MS,
  }: { ids?: string[] | null; force?: boolean; limit?: number; concurrency?: number; deadlineMs?: number } = {},
): Promise<SortReport> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const tasks = await deps.claim(owner, ids, force, limit);
  const report: SortReport = { claimed: tasks.length, sorted: 0, failed: 0, released: 0, errors: [] };
  if (tasks.length === 0) return report;

  let ctx: Context;
  try {
    ctx = await deps.context(owner);
  } catch (error) {
    await Promise.all(tasks.map((t) => deps.finish(owner, t.id, false).catch(() => undefined)));
    report.failed = tasks.length;
    report.errors.push(error instanceof Error ? error.message : String(error));
    return report;
  }

  const queue = [...tasks];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) {
      if (now() - startedAt > deadlineMs) {
        queue.unshift(task);
        return;
      }
      try {
        await sortOne(deps, owner, task, ctx, force);
        report.sorted++;
      } catch (error) {
        report.failed++;
        const message = error instanceof Error ? error.message : String(error);
        if (!report.errors.includes(message)) report.errors.push(message);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  if (queue.length > 0) {
    // Out of time: hand the rest back for the next run instead of holding them past the claim.
    report.released = queue.length;
    await deps.release(owner, queue.map((t) => t.id)).catch(() => undefined);
  }
  return report;
}

/**
 * One job_runs row per sweep: failed if any task failed, or while tasks wait after using their
 * attempts (`waiting`, retried daily: review F5), with the first distinct reasons.
 */
export function sweepRun(report: SortReport, waiting = 0): { status: 'ok' | 'failed'; detail: string } {
  const head = `Sorted ${report.sorted} of ${report.claimed} task${report.claimed === 1 ? '' : 's'}`;
  const parts = [head];
  if (report.failed > 0) parts.push(`${report.failed} failed: ${report.errors.slice(0, 3).join('; ')}`);
  if (waiting > 0) parts.push(`${waiting} task${waiting === 1 ? '' : 's'} waiting after failed attempts (retried daily)`);
  const detail = parts.join('; ').slice(0, 500);
  return { status: report.failed > 0 || waiting > 0 ? 'failed' : 'ok', detail };
}
