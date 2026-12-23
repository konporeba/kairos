-- S-16 phase 1: the AI suggests merging a new task into an open task that is the same item
-- (FR-006). Nothing merges here: phase 2 adds the merge itself.
--
-- * pg_trgm: a shortlist of open top-level tasks whose titles look like the new task's
--   (sync.merge_text: lowercased, unaccented). Claude only judges that shortlist, and is not
--   asked at all when it is empty.
-- * public.merge_candidates: the shortlist, at most 5, best first. Only tasks captured before
--   this one (the older task stays). Never the task itself, a completed, deleted or sub task, a task of the same repeat series, or a pair the owner
--   already marked "Not the same".
-- * public.suggest_merge: logs the suggestion on the new task as ai_changes field 'merge'
--   (kind 'suggested', after = {"into": <task id>, "title": <its title>}).
-- * Learning: the 'merge' confidence group. A merge is only ever suggested, so its bar is
--   suggest_at (default 0.80): 3 or more of the last 10 decided suggestions dismissed raise it
--   by 0.03 (at most 0.95); 9 or more accepted lower it by 0.03 (at least 0.70).
--   public.adjust_ai_thresholds is redefined from 20270115090000_agent_threshold_filter.sql,
--   unchanged, with that group added at the end.

create extension if not exists pg_trgm with schema extensions;

-- Text as the duplicate search compares it: unaccented and lowercased ("Zadzwoń" = "zadzwon").
-- Immutable so it can be indexed; the two-argument unaccent names its dictionary.
create function sync.merge_text(p_text text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select lower(extensions.unaccent('extensions.unaccent'::regdictionary, lower(coalesce(p_text, ''))));
$$;

revoke execute on function sync.merge_text(text) from public, anon;
grant execute on function sync.merge_text(text) to authenticated, service_role;

create index tasks_merge_title_trgm_idx on public.tasks
  using gin (sync.merge_text(title) extensions.gin_trgm_ops)
  where completed_at is null and deleted_at is null and parent_id is null;

-- --- The merge confidence group --------------------------------------------------------------

alter table public.ai_thresholds drop constraint ai_thresholds_field_group_check;
alter table public.ai_thresholds
  add constraint ai_thresholds_field_group_check
  check (field_group in ('list', 'tags', 'important', 'urgent', 'title', 'keywords', 'merge'));

-- --- The shortlist ----------------------------------------------------------------------------

-- Whether the owner already said two tasks are not the same (either way round).
create function sync.merge_dismissed(p_owner uuid, p_a uuid, p_b uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.ai_changes a
    where a.owner_id = p_owner and a.field = 'merge' and a.kind = 'suggested' and a.status = 'dismissed'
      and ((a.row_id = p_a and a.after ->> 'into' = p_b::text)
        or (a.row_id = p_b and a.after ->> 'into' = p_a::text))
  );
$$;

revoke execute on function sync.merge_dismissed(uuid, uuid, uuid) from public, anon, authenticated;

create function public.merge_candidates(p_owner uuid, p_task uuid, p_limit integer default 5)
returns table (id uuid, title text, notes_head text, due_date date, captured_at timestamptz, similarity real)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_task public.tasks;
  v_text text;
begin
  select * into v_task from public.tasks t where t.id = p_task and t.owner_id = p_owner;
  if not found then
    return;
  end if;
  v_text := sync.merge_text(v_task.title);
  if char_length(btrim(v_text)) < 3 then
    return;
  end if;
  return query
    with recursive up as (
      -- The task's repeat series: every task it was copied from, and every copy made of those.
      select t.id, t.repeat_of from public.tasks t where t.id = p_task
      union
      select t.id, t.repeat_of from public.tasks t join up on t.id = up.repeat_of where t.owner_id = p_owner
    ), series as (
      select up.id from up
      union
      select t.id from public.tasks t join series s on t.repeat_of = s.id where t.owner_id = p_owner
    )
    select c.id, c.title, left(c.notes, 500), c.due_date, c.captured_at,
           greatest(extensions.similarity(sync.merge_text(c.title), v_text),
                    extensions.word_similarity(v_text, sync.merge_text(c.title)),
                    extensions.word_similarity(sync.merge_text(c.title), v_text)) as similarity
    from public.tasks c
    where c.owner_id = p_owner
      and c.id <> p_task
      -- Only an earlier capture: the older task stays, so the suggestion sits on the newer one,
      -- even when both are sorted in one run (an offline queue, a meeting import).
      and (c.captured_at, c.id) < (v_task.captured_at, v_task.id)
      and c.completed_at is null and c.deleted_at is null and c.parent_id is null
      -- Copies of one repeating task are never the same item as each other.
      and c.id not in (select series.id from series)
      and (sync.merge_text(c.title) operator(extensions.%) v_text
           or v_text operator(extensions.<%) sync.merge_text(c.title)
           or sync.merge_text(c.title) operator(extensions.<%) v_text)
      and not sync.merge_dismissed(p_owner, p_task, c.id)
    order by 6 desc, c.captured_at
    limit least(greatest(coalesce(p_limit, 5), 0), 5);
end;
$$;

comment on function public.merge_candidates(uuid, uuid, integer) is
  'S-16: open top-level tasks whose title looks like the task''s (pg_trgm), at most 5, best first; never one the owner said is not the same. Service role only.';
revoke execute on function public.merge_candidates(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.merge_candidates(uuid, uuid, integer) to service_role;

-- --- The suggestion ---------------------------------------------------------------------------

-- Logs "Same as <into>?" on p_task. Refused (22023) when either task is not open and top-level,
-- or the owner already said they are not the same. Replaces an open merge suggestion on p_task.
create function public.suggest_merge(p_owner uuid, p_task uuid, p_into uuid, p_confidence numeric, p_model text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_into public.tasks;
  v_id uuid;
begin
  if p_task = p_into then
    raise exception 'a task is not its own duplicate' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.tasks t
    where t.id = p_task and t.owner_id = p_owner
      and t.completed_at is null and t.deleted_at is null and t.parent_id is null
  ) then
    raise exception 'task % is not open', p_task using errcode = '22023';
  end if;
  select * into v_into from public.tasks t
  where t.id = p_into and t.owner_id = p_owner
    and t.completed_at is null and t.deleted_at is null and t.parent_id is null;
  if not found then
    raise exception 'task % is not open', p_into using errcode = '22023';
  end if;
  if sync.merge_dismissed(p_owner, p_task, p_into) then
    raise exception 'the owner said these are not the same' using errcode = '22023';
  end if;

  update public.ai_changes a set status = 'superseded'
  where a.row_id = p_task and a.field = 'merge' and a.kind = 'suggested' and a.status = 'active';

  insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
  values (p_owner, p_task, 'merge', 'null'::jsonb,
          jsonb_build_object('into', p_into, 'title', v_into.title),
          least(1, greatest(0, p_confidence)), p_model, 'suggested', gen_random_uuid())
  returning id into v_id;
  return v_id;
end;
$$;

comment on function public.suggest_merge(uuid, uuid, uuid, numeric, text) is
  'S-16: logs a merge suggestion on a new task (ai_changes field merge). Service role only.';
revoke execute on function public.suggest_merge(uuid, uuid, uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.suggest_merge(uuid, uuid, uuid, numeric, text) to service_role;

-- --- Learning the merge bar -------------------------------------------------------------------

create function sync.adjust_merge_threshold(p_owner uuid)
returns setof public.ai_threshold_changes
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
  v_at numeric;
  v_next numeric;
  v_decided int;
  v_accepted int;
  v_reason text;
begin
  insert into public.ai_thresholds (owner_id, field_group, auto_at, suggest_at) values (p_owner, 'merge', 1, 0.80)
  on conflict (owner_id, field_group) do nothing;

  select t.suggest_at, t.adjusted_at into v_at, v_since
  from public.ai_thresholds t
  where t.owner_id = p_owner and t.field_group = 'merge'
  for update;

  select count(*), count(*) filter (where a.status = 'accepted')
  into v_decided, v_accepted
  from (
    select a.status from public.ai_changes a
    where a.owner_id = p_owner and a.field = 'merge' and a.kind = 'suggested'
      and a.status in ('accepted', 'dismissed')
      and (v_since is null or a.updated_at > v_since)
    order by a.updated_at desc
    limit 10
  ) a;

  v_next := v_at;
  if v_decided - v_accepted >= 3 then
    v_next := least(0.95, v_at + 0.03);
    v_reason := format('You said %s of the last %s suggested merges were not the same', v_decided - v_accepted, v_decided);
  elsif v_decided >= 10 and v_accepted >= 9 then
    v_next := greatest(0.70, v_at - 0.03);
    v_reason := format('You merged %s of the last %s suggested duplicates', v_accepted, v_decided);
  end if;

  if v_reason is not null and v_next <> v_at then
    update public.ai_thresholds t set suggest_at = v_next, adjusted_at = now()
    where t.owner_id = p_owner and t.field_group = 'merge';
    return query
      insert into public.ai_threshold_changes (owner_id, field_group, auto_before, auto_after, reason)
      values (p_owner, 'merge', v_at, v_next, v_reason)
      returning *;
  elsif v_reason is not null then
    update public.ai_thresholds t set adjusted_at = now()
    where t.owner_id = p_owner and t.field_group = 'merge';
  end if;
end;
$$;

comment on function sync.adjust_merge_threshold(uuid) is
  'S-16: moves the merge suggestion bar (suggest_at) from the owner''s Merge / Not the same taps; logged in ai_threshold_changes (auto_before/auto_after hold the suggest_at values).';
revoke execute on function sync.adjust_merge_threshold(uuid) from public, anon, authenticated;

create or replace function public.adjust_ai_thresholds(p_owner uuid)
returns setof public.ai_threshold_changes
language plpgsql
security definer
set search_path = ''
as $$
declare
  groups constant text[][] := array[['list', 'list_id'], ['tags', 'tag_ids'], ['important', 'important'], ['urgent', 'urgent']];
  v_group text;
  v_field text;
  v_since timestamptz;
  v_auto numeric;
  v_next numeric;
  v_corrected int;
  v_decided int;
  v_accepted int;
  v_reason text;
  i int;
begin
  for i in 1 .. array_length(groups, 1) loop
    v_group := groups[i][1];
    v_field := groups[i][2];

    insert into public.ai_thresholds (owner_id, field_group) values (p_owner, v_group)
    on conflict (owner_id, field_group) do nothing;

    select t.auto_at, t.adjusted_at into v_auto, v_since
    from public.ai_thresholds t
    where t.owner_id = p_owner and t.field_group = v_group
    for update;

    -- The last 20 auto-applied changes since the last move; corrected = undone, or the owner
    -- changed the field away from the AI's value within 7 days of it (review F9: a much later
    -- move, or tags added on top, is not a correction).
    select count(*) filter (
             where a.status = 'undone'
                or (coalesce(t.field_source ->> v_field, '') = 'owner'
                    and (t.field_edited_at ->> v_field)::timestamptz > a.created_at
                    and (t.field_edited_at ->> v_field)::timestamptz <= a.created_at + interval '7 days'
                    and to_jsonb(t) -> v_field is distinct from a.after
                    and not (v_field = 'tag_ids' and to_jsonb(t) -> v_field @> a.after)))
    into v_corrected
    from (
      select * from public.ai_changes a
      where a.owner_id = p_owner and a.field = v_field and a.kind = 'applied' and a.client_id is null
        and (v_since is null or a.created_at > v_since)
      order by a.created_at desc
      limit 20
    ) a
    left join public.tasks t on t.id = a.row_id;

    -- The last 20 suggestions the owner decided since the last move.
    select count(*), count(*) filter (where a.status = 'accepted')
    into v_decided, v_accepted
    from (
      select a.status from public.ai_changes a
      where a.owner_id = p_owner and a.field = v_field and a.kind = 'suggested'
        and a.status in ('accepted', 'dismissed')
        and (v_since is null or a.updated_at > v_since)
      order by a.updated_at desc
      limit 20
    ) a;

    v_next := v_auto;
    v_reason := null;
    if v_corrected >= 3 then
      v_next := least(0.98, v_auto + 0.03);
      v_reason := format('You corrected %s of the AI''s recent changes', v_corrected);
    elsif v_decided >= 20 and v_accepted >= 19 then
      v_next := greatest(0.80, v_auto - 0.03);
      v_reason := format('You accepted %s of the last %s suggestions', v_accepted, v_decided);
    end if;

    if v_reason is not null and v_next <> v_auto then
      update public.ai_thresholds t set auto_at = v_next, adjusted_at = now()
      where t.owner_id = p_owner and t.field_group = v_group;
      return query
        insert into public.ai_threshold_changes (owner_id, field_group, auto_before, auto_after, reason)
        values (p_owner, v_group, v_auto, v_next, v_reason)
        returning *;
    elsif v_reason is not null then
      -- At a bound: nothing to move, but start counting again.
      update public.ai_thresholds t set adjusted_at = now()
      where t.owner_id = p_owner and t.field_group = v_group;
    end if;
  end loop;

  -- S-16: the merge suggestion bar.
  return query select * from sync.adjust_merge_threshold(p_owner);
end;
$$;
