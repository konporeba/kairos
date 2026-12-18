-- S-04 phase 3: the AI learns from the owner's corrections by moving its confidence bars
-- (FR-007). Not destructive: adds a column, a table and a function.
--
-- Per field group the AI decides with a confidence (list, tags, important, urgent), the
-- outcomes since the group's last adjustment are counted:
-- * auto-applied changes the owner undid or overwrote: 3 or more among the last 20 raise the
--   group's auto_at by 0.03 (at most 0.98) — the AI asks more and applies less on its own;
-- * decided suggestions (accepted or dismissed): 19 or more of the last 20 accepted lower
--   auto_at by 0.03 (at least 0.80) — the AI applies more on its own.
-- suggest_at stays 0.67. Counting starts again after each move, so one bad streak moves the
-- bar once. Every move is logged in ai_threshold_changes for the AI activity screen.
-- Title and keywords are written without a confidence, so their bars never move.

alter table public.ai_thresholds add column adjusted_at timestamptz;
comment on column public.ai_thresholds.adjusted_at is 'When learning last moved auto_at; outcomes before it are not counted again.';

create table public.ai_threshold_changes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  field_group text not null,
  auto_before numeric not null,
  auto_after numeric not null,
  reason text not null,
  created_at timestamptz not null default now()
);

comment on table public.ai_threshold_changes is 'Each time learning moved a confidence bar, and why. Server-written.';

create index ai_threshold_changes_owner_created_idx on public.ai_threshold_changes (owner_id, created_at desc);

alter table public.ai_threshold_changes enable row level security;

create policy "owner can read own threshold changes" on public.ai_threshold_changes for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.ai_threshold_changes from anon, authenticated;
grant select on public.ai_threshold_changes to authenticated;

create function public.adjust_ai_thresholds(p_owner uuid)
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
    -- set the field after the AI did.
    select count(*) filter (
             where a.status = 'undone'
                or (coalesce(t.field_source ->> v_field, '') = 'owner'
                    and (t.field_edited_at ->> v_field)::timestamptz > a.created_at))
    into v_corrected
    from (
      select * from public.ai_changes a
      where a.owner_id = p_owner and a.field = v_field and a.kind = 'applied'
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

comment on function public.adjust_ai_thresholds(uuid) is
  'Server only (service role): moves the owner''s AI confidence bars from their corrections. See migration 20261218090000.';

revoke execute on function public.adjust_ai_thresholds(uuid) from public, anon, authenticated;
grant execute on function public.adjust_ai_thresholds(uuid) to service_role;
