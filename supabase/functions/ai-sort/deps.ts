// The ai-sort function's I/O: the database calls and AI providers sortOwnerTasks needs. Shared
// with kairos-mcp (S-18), which sorts the tasks an AI tool creates right after saving them.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { AI_TAG_LIMIT, today } from '../_shared/http.ts';
import { callJev, type Named } from '../_shared/jev.ts';
import { createClaude, matchDuplicate, tidyTask } from '../_shared/claude.ts';
import { bandsFrom, type MergeCandidate, mergeAtFrom, type SortDeps, type TaskRow } from './sort.ts';

const TASK_COLUMNS = 'id,title,raw_input,notes,due_date,list_id,tag_ids,important,urgent,keywords,research_hint,research_dismissed_at,completed_at,parent_id,repeat_of,ai_sorted_at,field_source,field_edited_at';

export function deps(db: SupabaseClient): SortDeps {
  let claude: ReturnType<typeof createClaude> | undefined;
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  return {
    async claim(owner, ids, force, limit) {
      const result = await db.rpc('claim_ai_sort', { p_owner: owner, p_ids: ids, p_force: force, p_limit: limit }).select(TASK_COLUMNS);
      return check(result, 'claim tasks') as unknown as TaskRow[];
    },
    async context(owner) {
      const [lists, tags, thresholds, settings] = await Promise.all([
        db.from('lists').select('id,name').eq('owner_id', owner).is('deleted_at', null).order('name'),
        db.rpc('ai_sort_tags', { p_owner: owner, p_limit: AI_TAG_LIMIT }),
        db.from('ai_thresholds').select('field_group,auto_at,suggest_at').eq('owner_id', owner),
        db.from('owner_settings').select('time_zone').eq('owner_id', owner).maybeSingle(),
      ]);
      const thresholdRows = check(thresholds, 'read thresholds') ?? [];
      return {
        lists: check(lists, 'read lists') as Named[],
        tags: (check(tags, 'read tags') ?? []) as Named[],
        bands: bandsFrom(thresholdRows),
        mergeAt: mergeAtFrom(thresholdRows),
        timeZone: (settings.data as { time_zone?: string } | null)?.time_zone ?? undefined,
      };
    },
    jev: (body) => callJev(Deno.env.get('TYPESAFE_API_KEY'), body),
    async tidy(input) {
      claude ??= createClaude(Deno.env.get('ANTHROPIC_API_KEY'));
      return await tidyTask(claude, input);
    },
    async candidates(owner, taskId) {
      return (check(await db.rpc('merge_candidates', { p_owner: owner, p_task: taskId }), 'find duplicates') ?? []) as MergeCandidate[];
    },
    async matchDuplicate(input) {
      claude ??= createClaude(Deno.env.get('ANTHROPIC_API_KEY'));
      return await matchDuplicate(claude, input);
    },
    async suggestMerge(owner, taskId, into, confidence, model) {
      check(
        await db.rpc('suggest_merge', { p_owner: owner, p_task: taskId, p_into: into, p_confidence: confidence, p_model: model }),
        'suggest merge',
      );
    },
    async apply(owner, taskId, decisions, batch) {
      check(await db.rpc('apply_ai_sort', { p_owner: owner, p_task: taskId, p_decisions: decisions, p_batch: batch }), 'save AI changes');
    },
    async finish(owner, taskId, ok) {
      check(await db.rpc('finish_ai_sort', { p_owner: owner, p_task: taskId, p_ok: ok }), 'finish sort');
    },
    async release(owner, taskIds) {
      check(await db.rpc('release_ai_sort', { p_owner: owner, p_ids: taskIds }), 'release claims');
    },
    today,
    newId: () => crypto.randomUUID(),
  };
}
