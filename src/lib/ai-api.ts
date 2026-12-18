// Read-only server lookups for the AI screens that are not part of offline sync: the
// confidence bars and how learning moved them (S-04 phase 3). Online only; a failure just
// leaves that part of the screen out.
import { supabase } from '@/lib/supabase';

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
