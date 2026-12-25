-- TickTick-style rework, round three.
--
-- * lists.icon / tags.icon: an interface icon the owner picks for a list or a tag (shown in the
--   list navigation and on task rows instead of a coloured dot). The app's icon name, letters
--   only; null = the default icon. Synced like the colour.
-- * owner_settings.owner_names: the names that mean the owner in meeting notes ("Konrad
--   Poręba", "Konrad", "KP"), besides the name Wispr Flow gives. The meeting-notes reader keeps
--   an action item for one of them as the owner's own task, never as waiting for them. The
--   owner's; at most 8 names, each 1–80 characters; the AI never sets them.

alter table public.lists add column icon text check (icon is null or icon ~ '^[a-zA-Z]{1,32}$');
alter table public.tags add column icon text check (icon is null or icon ~ '^[a-zA-Z]{1,32}$');
comment on column public.lists.icon is 'Interface icon name the owner picked; null = the default list icon.';
comment on column public.tags.icon is 'Interface icon name the owner picked; null = the default tag icon.';

alter table public.owner_settings
  add column owner_names text[] not null default '{}' check (cardinality(owner_names) <= 8);
comment on column public.owner_settings.owner_names is 'Names that mean the owner in meeting notes, besides Wispr''s: such an action item is the owner''s task, never waiting for them.';

-- An icon name as stored: letters only, else null (an unknown or empty value clears it).
create or replace function sync.icon_or_null(value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when value ~ '^[a-zA-Z]{1,32}$' then value end
$$;

-- The owner's names as stored: tidied, blanks and repeats (any case) dropped; refuses anything
-- but an array of up to 8 strings of at most 80 characters.
create or replace function sync.owner_names(value jsonb)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out text[] := '{}';
  v_name text;
  v_item jsonb;
begin
  if jsonb_typeof(value) is distinct from 'array' then
    raise exception 'owner_names must be a list of names' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(value) loop
    if jsonb_typeof(v_item) <> 'string' then
      raise exception 'owner_names must be a list of names' using errcode = '22023';
    end if;
    v_name := btrim(regexp_replace(v_item #>> '{}', '\s+', ' ', 'g'));
    if char_length(v_name) > 80 then
      raise exception 'a name must be at most 80 characters' using errcode = '22023';
    end if;
    if v_name <> '' and not exists (select 1 from unnest(v_out) n where lower(n) = lower(v_name)) then
      v_out := v_out || v_name;
    end if;
  end loop;
  if cardinality(v_out) > 8 then
    raise exception 'at most 8 names' using errcode = '22023';
  end if;
  return v_out;
end;
$$;

create or replace function sync.apply_list_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'folder_id', 'colour', 'icon', 'deleted_at'], 'list');

  select l.field_edited_at, l.field_source into v_stamps, v_sources
  from public.lists l where l.id = v_id for update;

  if not found then
    if not v_fields ? 'name' then
      raise exception 'a new list needs a name' using errcode = '22023';
    end if;
    insert into public.lists (id, owner_id, folder_id, name, colour, icon, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      sync.uuid_or_null(v_fields ->> 'folder_id'),
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      v_fields ->> 'colour',
      sync.icon_or_null(v_fields ->> 'icon'),
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.lists l set
      name       = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else l.name end,
      folder_id  = case when v_apply ? 'folder_id' then sync.uuid_or_null(v_apply ->> 'folder_id') else l.folder_id end,
      colour     = case when v_apply ? 'colour' then v_apply ->> 'colour' else l.colour end,
      icon       = case when v_apply ? 'icon' then sync.icon_or_null(v_apply ->> 'icon') else l.icon end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else l.deleted_at end,
      field_edited_at = l.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = l.field_source || sync.stamp(v_apply, v_src)
    where l.id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function sync.apply_tag_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'colour', 'icon', 'deleted_at'], 'tag');

  select l.field_edited_at, l.field_source into v_stamps, v_sources
  from public.tags l where l.id = v_id for update;

  if not found then
    if not v_fields ? 'name' then
      raise exception 'a new tag needs a name' using errcode = '22023';
    end if;
    insert into public.tags (id, owner_id, name, colour, icon, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      v_fields ->> 'colour',
      sync.icon_or_null(v_fields ->> 'icon'),
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.tags l set
      name       = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else l.name end,
      colour     = case when v_apply ? 'colour' then v_apply ->> 'colour' else l.colour end,
      icon       = case when v_apply ? 'icon' then sync.icon_or_null(v_apply ->> 'icon') else l.icon end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else l.deleted_at end,
      field_edited_at = l.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = l.field_source || sync.stamp(v_apply, v_src)
    where l.id = v_id;
  end if;
  return v_id;
end;
$$;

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
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end', 'work_days', 'time_zone', 'follow_up_time', 'review_day', 'review_time', 'home_area', 'research_radius_km', 'owner_names'], 'setting');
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
  -- S-28: the home area and radius are the owner's; the AI never sets them. A blank area clears it.
  if (v_fields ? 'home_area' or v_fields ? 'research_radius_km') and coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change the home area' using errcode = '22023';
  end if;
  if v_fields ? 'home_area' then
    if jsonb_typeof(v_fields -> 'home_area') not in ('string', 'null') then
      raise exception 'home_area must be text or null' using errcode = '22023';
    end if;
    if char_length(btrim(coalesce(v_fields ->> 'home_area', ''))) > 120 then
      raise exception 'home_area must be at most 120 characters' using errcode = '22023';
    end if;
  end if;
  if v_fields ? 'research_radius_km' and coalesce(v_fields ->> 'research_radius_km', '') not in ('10', '25', '50') then
    raise exception 'research_radius_km must be 10, 25 or 50' using errcode = '22023';
  end if;
  -- The names that mean the owner in meeting notes: the owner's; the AI never sets them.
  if v_fields ? 'owner_names' then
    if coalesce(change ->> 'source', 'owner') = 'ai' then
      raise exception 'the AI may not change the owner''s names' using errcode = '22023';
    end if;
    perform sync.owner_names(v_fields -> 'owner_names');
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
      home_area   = case when v_apply ? 'home_area' then nullif(btrim(regexp_replace(coalesce(v_apply ->> 'home_area', ''), '\s+', ' ', 'g')), '') else s.home_area end,
      research_radius_km = case when v_apply ? 'research_radius_km' then (v_apply ->> 'research_radius_km')::smallint else s.research_radius_km end,
      owner_names = case when v_apply ? 'owner_names' then sync.owner_names(v_apply -> 'owner_names') else s.owner_names end,
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;
