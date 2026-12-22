-- S-18 review fix: the confidence bars (FR-007) learn only from the app's own AI. A change an AI
-- tool made (ai_changes.client_id set) is the owner acting through the tool: undoing or editing
-- it later is not a correction of the AI sort, so it is left out of the "last 20 auto-applied
-- changes". Same function as 20261219120000_ai_sort_review_fixes.sql, with that one filter.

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
end;
$$;
