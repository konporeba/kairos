-- S-20: the ready-by dates the owner shared (FR-025).
--
-- * ready_by_shares: one row per copied forecast. late_on is the promised day; the newest row of
--   a task that is not withdrawn is the promise the app watches. Older rows stay, so S-26 can
--   report how many promises held.
-- * The device writes them through apply_changes; the AI never does. After the insert only
--   withdrawn_at ("Not shared") changes. The forecast itself is computed on the device.

create table public.ready_by_shares (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  early_on date not null,
  late_on date not null,
  confidence text not null check (confidence in ('high', 'medium', 'low')),
  shared_at timestamptz not null,
  withdrawn_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (early_on <= late_on)
);
comment on table public.ready_by_shares is 'Ready-by dates the owner shared (S-20). The newest one of a task that is not withdrawn is its promise.';
comment on column public.ready_by_shares.late_on is 'The promised day: the late end of the shared range.';
comment on column public.ready_by_shares.withdrawn_at is 'Set by "Not shared": the text was copied but never sent.';

create index ready_by_shares_owner_updated_at_idx on public.ready_by_shares (owner_id, updated_at);
create index ready_by_shares_task_idx on public.ready_by_shares (task_id);

create trigger ready_by_shares_set_updated_at before update on public.ready_by_shares
  for each row execute function public.set_updated_at();

alter table public.ready_by_shares enable row level security;

create policy "owner can read own ready-by shares" on public.ready_by_shares for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own ready-by shares" on public.ready_by_shares for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own ready-by shares" on public.ready_by_shares for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policy and no delete grant: shares go when their task is deleted for good.
-- Writes are column-limited: what was shared never changes.
revoke all on public.ready_by_shares from anon, authenticated;
grant select on public.ready_by_shares to authenticated;
grant insert (id, task_id, early_on, late_on, confidence, shared_at, withdrawn_at, field_edited_at, field_source) on public.ready_by_shares to authenticated;
grant update (withdrawn_at, field_edited_at, field_source) on public.ready_by_shares to authenticated;

create function sync.apply_ready_by_share_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_fields jsonb := change -> 'fields';
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_row public.ready_by_shares;
  v_apply jsonb;
  v_early date;
  v_late date;
begin
  perform sync.check_change(change, array['task_id', 'early_on', 'late_on', 'confidence', 'shared_at', 'withdrawn_at'], 'ready-by share');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'only the owner shares dates' using errcode = '42501';
  end if;

  select * into v_row from public.ready_by_shares r where r.id = v_id for update;

  if not found then
    v_early := (v_fields ->> 'early_on')::date;
    v_late := (v_fields ->> 'late_on')::date;
    if v_early is null or v_late is null or v_fields ->> 'shared_at' is null
       or coalesce(v_fields ->> 'confidence', '') not in ('high', 'medium', 'low') then
      raise exception 'a new ready-by share needs early_on, late_on, confidence (high, medium or low) and shared_at' using errcode = '22023';
    end if;
    -- The owner's own task only (RLS hides other owners' tasks). Refused as bad data (22023), so
    -- the device sets this change aside instead of retrying it forever.
    if not exists (select 1 from public.tasks t where t.id = sync.uuid_or_null(v_fields ->> 'task_id')) then
      raise exception 'a date can only be shared for your own task' using errcode = '22023';
    end if;
    -- owner_id comes from its default, auth.uid().
    insert into public.ready_by_shares (id, task_id, early_on, late_on, confidence, shared_at, withdrawn_at, field_edited_at, field_source)
    values (
      v_id, (v_fields ->> 'task_id')::uuid, least(v_early, v_late), v_late, v_fields ->> 'confidence',
      (v_fields ->> 'shared_at')::timestamptz, (v_fields ->> 'withdrawn_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  -- What was shared never changes; only "Not shared" does.
  v_apply := sync.winning_fields(change, v_row.field_edited_at, v_row.field_source);
  if v_apply ? 'withdrawn_at' then
    update public.ready_by_shares r set
      withdrawn_at = (v_apply ->> 'withdrawn_at')::timestamptz,
      field_edited_at = r.field_edited_at || jsonb_build_object('withdrawn_at', v_at),
      field_source    = r.field_source || jsonb_build_object('withdrawn_at', v_src)
    where r.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_ready_by_share_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_ready_by_share_change(jsonb) to authenticated;

-- --- The one write entry point, now with ready-by shares -----------------------------------

create or replace function public.apply_changes(changes jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  change jsonb;
  v_task_ids uuid[] := '{}';
  v_folder_ids uuid[] := '{}';
  v_list_ids uuid[] := '{}';
  v_tag_ids uuid[] := '{}';
  v_ai_ids uuid[] := '{}';
  v_setting_ids uuid[] := '{}';
  v_meeting_ids uuid[] := '{}';
  v_plan_ids uuid[] := '{}';
  v_week_ids uuid[] := '{}';
  v_note_ids uuid[] := '{}';
  v_entry_ids uuid[] := '{}';
  v_share_ids uuid[] := '{}';
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    case change ->> 'entity'
      when 'task' then v_task_ids := v_task_ids || sync.apply_task_change(change);
      when 'folder' then v_folder_ids := v_folder_ids || sync.apply_folder_change(change);
      when 'list' then v_list_ids := v_list_ids || sync.apply_list_change(change);
      when 'tag' then v_tag_ids := v_tag_ids || sync.apply_tag_change(change);
      when 'ai_change' then v_ai_ids := v_ai_ids || sync.apply_ai_change_change(change);
      when 'setting' then v_setting_ids := v_setting_ids || sync.apply_setting_change(change);
      when 'meeting' then v_meeting_ids := v_meeting_ids || sync.apply_meeting_change(change);
      when 'day_plan' then v_plan_ids := v_plan_ids || sync.apply_day_plan_change(change);
      when 'week_plan' then v_week_ids := v_week_ids || sync.apply_week_plan_change(change);
      when 'meeting_note' then v_note_ids := v_note_ids || sync.apply_meeting_note_change(change);
      when 'time_entry' then v_entry_ids := v_entry_ids || sync.apply_time_entry_change(change);
      when 'ready_by_share' then v_share_ids := v_share_ids || sync.apply_ready_by_share_change(change);
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]'),
    'folder', coalesce((select jsonb_agg(to_jsonb(f)) from public.folders f where f.id = any (v_folder_ids)), '[]'),
    'list', coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l where l.id = any (v_list_ids)), '[]'),
    'tag', coalesce((select jsonb_agg(to_jsonb(g)) from public.tags g where g.id = any (v_tag_ids)), '[]'),
    'ai_change', coalesce((select jsonb_agg(to_jsonb(a)) from public.ai_changes a where a.id = any (v_ai_ids)), '[]'),
    'setting', coalesce((select jsonb_agg(to_jsonb(s)) from public.owner_settings s where s.id = any (v_setting_ids)), '[]'),
    'meeting', coalesce((select jsonb_agg(to_jsonb(m)) from public.meetings m where m.id = any (v_meeting_ids)), '[]'),
    'day_plan', coalesce((select jsonb_agg(to_jsonb(p)) from public.day_plans p where p.id = any (v_plan_ids)), '[]'),
    'week_plan', coalesce((select jsonb_agg(to_jsonb(w)) from public.week_plans w where w.id = any (v_week_ids)), '[]'),
    'meeting_note', coalesce((select jsonb_agg(to_jsonb(n)) from public.meeting_notes n where n.id = any (v_note_ids)), '[]'),
    -- The closed-elsewhere runs come back with the next incremental fetch (their updated_at moved).
    'time_entry', coalesce((select jsonb_agg(to_jsonb(e)) from public.time_entries e where e.id = any (v_entry_ids)), '[]'),
    'ready_by_share', coalesce((select jsonb_agg(to_jsonb(r)) from public.ready_by_shares r where r.id = any (v_share_ids)), '[]')
  );
end;
$$;
