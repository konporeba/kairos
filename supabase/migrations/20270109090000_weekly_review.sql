-- S-27 phase 1: the weekly review. The owner's review day and time (when the weekly summary is
-- made and pushed), and one synced row per owner and Mon–Sun week, synced as entity
-- "weekly_review".
--
-- The owner writes opened_at and finished_at (first write wins, so two devices agree); the
-- weekly-summary job and function write the rest (summarised_at, figures, the summary text).
-- The row id is the same on every device and on the server (sync.weekly_review_id mirrors
-- weeklyReviewId in src/lib/weekly-reviews.ts), so a review opened before its summary exists
-- lands on the row the job fills later.
-- Changes: two owner_settings columns; a new table; sync.apply_setting_change and
-- public.apply_changes redefined from 20261228090000_waiting_for.sql and
-- 20270104090000_projects_goals.sql (every existing field and branch kept).

-- --- Settings ----------------------------------------------------------------------------------

alter table public.owner_settings
  add column review_day smallint not null default 7 check (review_day between 1 and 7),
  add column review_time time not null default '18:00';
comment on column public.owner_settings.review_day is 'ISO weekday (Monday = 1 … Sunday = 7) the weekly summary is made on (S-27).';
comment on column public.owner_settings.review_time is 'When the weekly summary is made and pushed, in the owner''s time zone (S-27).';

create or replace function sync.apply_setting_change(change jsonb)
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
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb;
begin
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end', 'work_days', 'time_zone', 'follow_up_time', 'review_day', 'review_time'], 'setting');
  if v_id is distinct from auth.uid() then
    raise exception 'a setting change must name the signed-in owner' using errcode = '42501';
  end if;
  -- Refuse a bad set before anything is written, whether or not it would win.
  if v_fields ? 'work_days' then
    perform sync.work_days(v_fields -> 'work_days');
  end if;
  -- S-10: a time zone Postgres knows (reminders, the roll-over and "today" use it).
  if v_fields ? 'time_zone' and not exists (select 1 from pg_catalog.pg_timezone_names where name = v_fields ->> 'time_zone') then
    raise exception 'unknown time zone: %', v_fields ->> 'time_zone' using errcode = '22023';
  end if;
  -- S-11: HH:MM.
  if v_fields ? 'follow_up_time' and coalesce(v_fields ->> 'follow_up_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'follow_up_time must be HH:MM' using errcode = '22023';
  end if;
  -- S-27: the review day and time are the owner's; the AI never sets them.
  if (v_fields ? 'review_day' or v_fields ? 'review_time') and coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change the weekly review time' using errcode = '22023';
  end if;
  if v_fields ? 'review_day' and coalesce(v_fields ->> 'review_day', '') !~ '^[1-7]$' then
    raise exception 'review_day must be 1 to 7' using errcode = '22023';
  end if;
  if v_fields ? 'review_time' and coalesce(v_fields ->> 'review_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'review_time must be HH:MM' using errcode = '22023';
  end if;

  select s.field_edited_at, s.field_source into v_stamps, v_sources
  from public.owner_settings s where s.owner_id = v_id for update;

  if not found then
    insert into public.owner_settings (owner_id, field_edited_at, field_source) values (v_id, '{}', '{}');
    v_stamps := '{}';
    v_sources := '{}';
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.owner_settings s set
      work_start = case when v_apply ? 'work_start' then (v_apply ->> 'work_start')::time else s.work_start end,
      work_end   = case when v_apply ? 'work_end' then (v_apply ->> 'work_end')::time else s.work_end end,
      best_start = case when v_apply ? 'best_start' then (v_apply ->> 'best_start')::time else s.best_start end,
      best_end   = case when v_apply ? 'best_end' then (v_apply ->> 'best_end')::time else s.best_end end,
      work_days  = case when v_apply ? 'work_days' then sync.work_days(v_apply -> 'work_days') else s.work_days end,
      time_zone  = case when v_apply ? 'time_zone' then v_apply ->> 'time_zone' else s.time_zone end,
      follow_up_time = case when v_apply ? 'follow_up_time' then (v_apply ->> 'follow_up_time')::time else s.follow_up_time end,
      review_day  = case when v_apply ? 'review_day' then (v_apply ->> 'review_day')::smallint else s.review_day end,
      review_time = case when v_apply ? 'review_time' then (v_apply ->> 'review_time')::time else s.review_time end,
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- The id every device and the server agree on -----------------------------------------------

-- 32-bit FNV-1a step as on the device (fnv in src/lib/day-plans.ts): xor the character code,
-- multiply by the FNV prime, keep 32 bits. Keys are ASCII (uuid, date, separators).
create function sync.fnv32(p_text text, p_seed bigint)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_h bigint := p_seed;
  i integer;
begin
  for i in 1 .. length(p_text) loop
    v_h := ((v_h # ascii(substr(p_text, i, 1))) * 16777619) & 4294967295;
  end loop;
  return v_h;
end;
$$;

-- The weekly review id for an owner and week: weeklyReviewId on the device (dayPlanId's scheme,
-- key "<owner>|weekly_review|<YYYY-MM-DD>"), uuid-shaped with version 4 and variant bits set.
create function sync.weekly_review_id(p_owner uuid, p_week_start date)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_key text := p_owner::text || '|weekly_review|' || to_char(p_week_start, 'YYYY-MM-DD');
  v_hex text;
  v_variant text;
begin
  select string_agg(lpad(to_hex(sync.fnv32(v_key, s.seed)), 8, '0'), '' order by s.ord) into v_hex
  from (values (1, 2166136261::bigint), (2, 16777619::bigint), (3, 2654435769::bigint), (4, 2246822507::bigint)) as s(ord, seed);
  v_variant := to_hex(((position(substr(v_hex, 17, 1) in '0123456789abcdef') - 1) & 3) | 8);
  return (substr(v_hex, 1, 8) || '-' || substr(v_hex, 9, 4) || '-4' || substr(v_hex, 14, 3) || '-'
          || v_variant || substr(v_hex, 18, 3) || '-' || substr(v_hex, 21, 12))::uuid;
end;
$$;

revoke execute on function sync.fnv32(text, bigint) from public, anon, service_role;
revoke execute on function sync.weekly_review_id(uuid, date) from public, anon, service_role;
grant execute on function sync.fnv32(text, bigint) to authenticated;
grant execute on function sync.weekly_review_id(uuid, date) to authenticated;

-- --- Weekly reviews ----------------------------------------------------------------------------

create table public.weekly_reviews (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1),
  opened_at timestamptz,
  finished_at timestamptz,
  summarised_at timestamptz,
  figures jsonb,
  summary_text text,
  summary_model text,
  summary_status text check (summary_status in ('pending', 'ok', 'failed')),
  summary_attempts smallint not null default 0,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, week_start)
);
comment on table public.weekly_reviews is 'One row per owner and Mon–Sun week (S-27): the weekly summary (figures, AI text) and when the owner opened and finished the review.';
comment on column public.weekly_reviews.figures is 'The week''s figures when the summary was made (sync.week_review_figures): for the push, the AI and offline viewing.';
comment on column public.weekly_reviews.finished_at is 'When the owner approved next week''s plan from the review (or finished it with nothing to approve).';

create index weekly_reviews_owner_updated_at_idx on public.weekly_reviews (owner_id, updated_at);

create trigger weekly_reviews_set_updated_at before update on public.weekly_reviews
  for each row execute function public.set_updated_at();

alter table public.weekly_reviews enable row level security;

create policy "owner can read own weekly reviews" on public.weekly_reviews for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own weekly reviews" on public.weekly_reviews for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own weekly reviews" on public.weekly_reviews for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policy: reviews are the habit's history.

-- A review change names the row by the shared id and carries its week. The owner may set only
-- opened_at and finished_at, each once (the first write wins: a later or replayed value never
-- moves it). The AI never writes a review.
create function sync.apply_weekly_review_change(change jsonb)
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
  v_week date;
  v_row public.weekly_reviews%rowtype;
  v_apply jsonb := '{}';
begin
  perform sync.check_change(change, array['week_start', 'opened_at', 'finished_at'], 'weekly review');
  if coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change a weekly review' using errcode = '22023';
  end if;

  select * into v_row from public.weekly_reviews w where w.id = v_id for update;
  if found then
    if v_row.owner_id is distinct from auth.uid() then
      raise exception 'a weekly review change must name the signed-in owner''s row' using errcode = '42501';
    end if;
    if v_fields ? 'week_start' and (v_fields ->> 'week_start')::date is distinct from v_row.week_start then
      raise exception 'a weekly review''s week cannot change' using errcode = '22023';
    end if;
  else
    v_week := (v_fields ->> 'week_start')::date;
    if v_week is null then
      raise exception 'a new weekly review needs week_start' using errcode = '22023';
    end if;
    if v_id is distinct from sync.weekly_review_id(auth.uid(), v_week) then
      raise exception 'a weekly review''s id must be the shared id of its owner and week' using errcode = '22023';
    end if;
    insert into public.weekly_reviews (id, owner_id, week_start) values (v_id, auth.uid(), v_week)
    returning * into v_row;
  end if;

  -- First write wins, per field.
  if v_fields ? 'opened_at' and v_row.opened_at is null and v_fields ->> 'opened_at' is not null then
    v_apply := v_apply || jsonb_build_object('opened_at', v_fields -> 'opened_at');
  end if;
  if v_fields ? 'finished_at' and v_row.finished_at is null and v_fields ->> 'finished_at' is not null then
    v_apply := v_apply || jsonb_build_object('finished_at', v_fields -> 'finished_at');
  end if;

  if v_apply <> '{}' then
    update public.weekly_reviews w set
      opened_at   = case when v_apply ? 'opened_at' then (v_apply ->> 'opened_at')::timestamptz else w.opened_at end,
      finished_at = case when v_apply ? 'finished_at' then (v_apply ->> 'finished_at')::timestamptz else w.finished_at end,
      field_edited_at = w.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = w.field_source || sync.stamp(v_apply, v_src)
    where w.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_weekly_review_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_weekly_review_change(jsonb) to authenticated;

-- --- The one write entry point, now with weekly reviews (from 20270104090000_projects_goals.sql)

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
  v_goal_ids uuid[] := '{}';
  v_project_ids uuid[] := '{}';
  v_review_ids uuid[] := '{}';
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
      when 'goal' then v_goal_ids := v_goal_ids || sync.apply_goal_change(change);
      when 'project' then v_project_ids := v_project_ids || sync.apply_project_change(change);
      when 'weekly_review' then v_review_ids := v_review_ids || sync.apply_weekly_review_change(change);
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
    'ready_by_share', coalesce((select jsonb_agg(to_jsonb(r)) from public.ready_by_shares r where r.id = any (v_share_ids)), '[]'),
    'goal', coalesce((select jsonb_agg(to_jsonb(g)) from public.goals g where g.id = any (v_goal_ids)), '[]'),
    -- A project whose last completion moved because of a task comes back with the next fetch.
    'project', coalesce((select jsonb_agg(to_jsonb(p)) from public.projects p where p.id = any (v_project_ids)), '[]'),
    'weekly_review', coalesce((select jsonb_agg(to_jsonb(w)) from public.weekly_reviews w where w.id = any (v_review_ids)), '[]')
  );
end;
$$;
