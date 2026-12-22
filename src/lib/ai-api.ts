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

export function groupLabel(group: string): string {
  return GROUP_LABELS[group] ?? group;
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
