-- S-07 phase 1: work days, the weekdays that count as working time for the 7-day overload check
-- (and later the week plan). ISO weekdays, Monday = 1 … Sunday = 7; default Monday–Friday.
-- Not destructive: one column with a default, and the settings merge redefined to accept it.

-- A valid set of ISO weekdays: 1 to 7 of them, each 1-7, none repeated.
create function sync.valid_work_days(days smallint[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select days is not null
    and cardinality(days) between 1 and 7
    and days <@ '{1,2,3,4,5,6,7}'::smallint[]
    and cardinality(days) = (select count(distinct d) from unnest(days) as d)
$$;

alter table public.owner_settings
  add column work_days smallint[] not null default '{1,2,3,4,5}',
  add constraint owner_settings_work_days_check check (sync.valid_work_days(work_days));

comment on column public.owner_settings.work_days is 'Working weekdays (ISO: Monday = 1 … Sunday = 7), at least one; default Monday–Friday.';

-- A JSON array of ISO weekdays as a sorted set, or an error (22023) when it is not one.
create function sync.work_days(value jsonb)
returns smallint[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_days smallint[];
begin
  if value is null or jsonb_typeof(value) <> 'array' or jsonb_array_length(value) = 0
     or exists (select 1 from jsonb_array_elements(value) e
                where jsonb_typeof(e) <> 'number' or (e #>> '{}') !~ '^[1-7]$') then
    raise exception 'work_days must be a non-empty array of weekdays 1-7' using errcode = '22023';
  end if;
  select array_agg(d order by d) into v_days
  from (select distinct (e #>> '{}')::smallint as d from jsonb_array_elements(value) e) s;
  if cardinality(v_days) <> jsonb_array_length(value) then
    raise exception 'work_days must not repeat a weekday' using errcode = '22023';
  end if;
  return v_days;
end;
$$;

revoke execute on function sync.work_days(jsonb) from public, anon, service_role;
grant execute on function sync.work_days(jsonb) to authenticated;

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
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end', 'work_days'], 'setting');
  if v_id is distinct from auth.uid() then
    raise exception 'a setting change must name the signed-in owner' using errcode = '42501';
  end if;
  -- Refuse a bad set before anything is written, whether or not it would win.
  if v_fields ? 'work_days' then
    perform sync.work_days(v_fields -> 'work_days');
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
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;
