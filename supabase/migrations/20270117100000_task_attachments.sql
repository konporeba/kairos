-- S-15 phase 2: attachments on a task (FR-013). The app's first file storage. Not destructive: a
-- bucket, policies, a table, functions and a trigger.
--
-- * Bucket `attachments`: private, 10 MB per file, images, PDFs and common office/text types,
--   enforced by Storage itself even if the app is bypassed. A file lives at <owner_id>/<file_id>.
--   The owner may upload into and read their own folder only; nobody updates or deletes through
--   the API (the purge job, phase 5, deletes with the service role). Tool tokens are already
--   refused on storage.objects (restrictive policy, 20270113090000).
-- * task_attachments: one row per task↔file link, synced to devices. The device uploads the
--   file first, then queues the row (sync.apply_task_attachment_change refuses a row whose file
--   is not there). After the insert only removed_at changes (Remove / Undo, later edit wins);
--   purged_at is server-only. At most 20 live attachments per task.
-- * The next copy of a repeating task links the same files (trigger on tasks): no re-upload.
-- * public.attachment_storage_used(): bytes the owner's unpurged files take, a shared file once.
-- * Server searches match live attachment names (search functions redefined from
--   20270117090000_task_notes.sql, signatures kept). apply_changes redefined from
--   20270109090000_weekly_review.sql with the new entity.

-- --- Bucket and storage policies -------------------------------------------------------------

create function sync.attachment_mime_types()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/plain',
    'text/csv',
    'text/markdown',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
$$;
grant execute on function sync.attachment_mime_types() to authenticated, service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attachments', 'attachments', false, 10485760, sync.attachment_mime_types())
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "owner can upload own attachments" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "owner can read own attachments" on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- --- task_attachments ------------------------------------------------------------------------

create table public.task_attachments (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  file_path text not null,
  name text not null check (char_length(name) between 1 and 200),
  mime_type text not null check (mime_type = any (sync.attachment_mime_types())),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  removed_at timestamptz,
  purged_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- <owner_id>/<file_id>: always inside the owner's own folder.
  check (file_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,100}$' and split_part(file_path, '/', 1) = owner_id::text)
);
comment on table public.task_attachments is 'Files attached to tasks (S-15): one row per task and file; a repeat copy links the same file.';
comment on column public.task_attachments.file_path is 'The object in the attachments bucket: <owner_id>/<file_id>.';
comment on column public.task_attachments.removed_at is 'Set by Remove, cleared by Undo; the file is purged 30 days after its last live link.';
comment on column public.task_attachments.purged_at is 'When the purge job deleted the file (server-only).';

create index task_attachments_task_idx on public.task_attachments (task_id);
create index task_attachments_file_path_idx on public.task_attachments (file_path);
create index task_attachments_owner_updated_at_idx on public.task_attachments (owner_id, updated_at, id);

create trigger task_attachments_set_updated_at before update on public.task_attachments
  for each row execute function public.set_updated_at();

alter table public.task_attachments enable row level security;
create policy "owner can read own attachments" on public.task_attachments for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own attachments" on public.task_attachments for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own attachments" on public.task_attachments for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "no tool tokens" on public.task_attachments as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

-- No delete: rows go with their task. What was attached never changes; only Remove / Undo does.
revoke all on public.task_attachments from anon, authenticated;
grant select on public.task_attachments to authenticated;
grant insert (id, task_id, file_path, name, mime_type, size_bytes, removed_at, field_edited_at, field_source)
  on public.task_attachments to authenticated;
grant update (removed_at, field_edited_at, field_source) on public.task_attachments to authenticated;

-- Fails when a task would hold more than 20 live attachments.
create function sync.check_attachment_cap(p_task uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if (select count(*) from public.task_attachments a
      where a.task_id = p_task and a.removed_at is null and a.purged_at is null) >= 20 then
    raise exception 'a task holds at most 20 attachments' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function sync.check_attachment_cap(uuid) from public, anon;
grant execute on function sync.check_attachment_cap(uuid) to authenticated;

create function sync.apply_task_attachment_change(change jsonb)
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
  v_row public.task_attachments;
  v_apply jsonb;
  v_task uuid;
  v_path text;
begin
  perform sync.check_change(change, array['task_id', 'file_path', 'name', 'mime_type', 'size_bytes', 'removed_at'], 'attachment');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'only the owner attaches files' using errcode = '42501';
  end if;

  select * into v_row from public.task_attachments a where a.id = v_id for update;

  if not found then
    v_task := sync.uuid_or_null(v_fields ->> 'task_id');
    v_path := v_fields ->> 'file_path';
    if v_task is null or v_path is null or v_fields ->> 'name' is null or v_fields ->> 'mime_type' is null
       or jsonb_typeof(v_fields -> 'size_bytes') is distinct from 'number' then
      raise exception 'a new attachment needs task_id, file_path, name, mime_type and size_bytes' using errcode = '22023';
    end if;
    -- The owner's own task only (RLS hides other owners' tasks). 22023: bad data, set aside.
    if not exists (select 1 from public.tasks t where t.id = v_task) then
      raise exception 'a file can only be attached to your own task' using errcode = '22023';
    end if;
    -- Upload, then row: the file must already be in the owner's folder.
    if not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = v_path) then
      raise exception 'the attachment''s file is not uploaded' using errcode = '22023';
    end if;
    if (v_fields ->> 'removed_at') is null then
      perform sync.check_attachment_cap(v_task);
    end if;
    insert into public.task_attachments (id, task_id, file_path, name, mime_type, size_bytes, removed_at, field_edited_at, field_source)
    values (
      v_id, v_task, v_path, left(btrim(v_fields ->> 'name'), 200), v_fields ->> 'mime_type',
      (v_fields ->> 'size_bytes')::bigint, (v_fields ->> 'removed_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  -- Only Remove / Undo changes a link; a purged file cannot come back.
  v_apply := sync.winning_fields(change, v_row.field_edited_at, v_row.field_source);
  if v_apply ? 'removed_at' and v_row.purged_at is null then
    if (v_apply ->> 'removed_at') is null and v_row.removed_at is not null then
      perform sync.check_attachment_cap(v_row.task_id);
    end if;
    update public.task_attachments a set
      removed_at = (v_apply ->> 'removed_at')::timestamptz,
      field_edited_at = a.field_edited_at || jsonb_build_object('removed_at', v_at),
      field_source = a.field_source || jsonb_build_object('removed_at', v_src)
    where a.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_task_attachment_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_task_attachment_change(jsonb) to authenticated;

-- --- Repeat copies share the files -----------------------------------------------------------

-- A new copy of a repeating task (device, AI tool or server subtask copy) links the original's
-- live files. Security definer: the copy may be made by a server job with no signed-in user.
create function sync.copy_attachments_to_repeat()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.task_attachments (id, owner_id, task_id, file_path, name, mime_type, size_bytes, field_edited_at, field_source)
  select gen_random_uuid(), a.owner_id, new.id, a.file_path, a.name, a.mime_type, a.size_bytes,
         jsonb_build_object('task_id', now(), 'file_path', now(), 'name', now(), 'mime_type', now(), 'size_bytes', now()),
         '{"task_id": "owner", "file_path": "owner", "name": "owner", "mime_type": "owner", "size_bytes": "owner"}'::jsonb
  from public.task_attachments a
  where a.task_id = new.repeat_of and a.owner_id = new.owner_id
    and a.removed_at is null and a.purged_at is null
  order by a.created_at, a.id
  limit 20;
  return new;
end;
$$;
revoke execute on function sync.copy_attachments_to_repeat() from public, anon, authenticated;

create trigger tasks_copy_attachments_to_repeat after insert on public.tasks
  for each row when (new.repeat_of is not null)
  execute function sync.copy_attachments_to_repeat();

-- --- Storage used ------------------------------------------------------------------------------

create function public.attachment_storage_used()
returns bigint
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(sum(f.size_bytes), 0)::bigint
  from (
    select distinct on (a.file_path) a.size_bytes
    from public.task_attachments a
    where a.owner_id = (select auth.uid()) and a.purged_at is null
    order by a.file_path, a.created_at
  ) f
$$;
comment on function public.attachment_storage_used() is
  'S-15: bytes the caller''s attachment files take (unpurged, a file shared by repeat copies counted once).';
revoke all on function public.attachment_storage_used() from public, anon;
grant execute on function public.attachment_storage_used() to authenticated;

-- --- Search over attachment names ------------------------------------------------------------

create or replace function public.search_completed_tasks(p_query text, p_limit integer default 50)
returns table (
  id uuid,
  title text,
  completed_at timestamptz,
  parent_title text,
  list_name text,
  tag_names text[]
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_words text[] := sync.search_words(p_query);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);
begin
  -- No words, or a single letter: nothing (it would match most of the history).
  if cardinality(v_words) = 0 or length(array_to_string(v_words, '')) < 2 then
    return;
  end if;

  return query
  with candidates as (
    select
      t.id,
      t.title,
      t.completed_at,
      t.parent_id,
      t.list_id,
      t.tag_ids,
      sync.search_words(t.title) as title_words,
      sync.search_words(concat_ws(' ',
        t.title,
        t.raw_input,
        t.notes,
        (select string_agg(a.name, ' ') from public.task_attachments a
           where a.task_id = t.id and a.removed_at is null and a.purged_at is null),
        array_to_string(t.keywords, ' '),
        (select string_agg(i ->> 'text', ' ')
           from jsonb_array_elements(case when jsonb_typeof(t.checklist) = 'array' then t.checklist else '[]'::jsonb end) as i),
        (select string_agg(g.name, ' ') from public.tags g where g.id = any (t.tag_ids) and g.deleted_at is null),
        (select l.name from public.lists l where l.id = t.list_id and l.deleted_at is null)
      )) as all_words
    from public.tasks t
    where t.owner_id = auth.uid()
      and t.deleted_at is null
      and t.completed_at < now() - interval '6 days'
  )
  select
    c.id,
    c.title,
    c.completed_at,
    p.title,
    l.name,
    coalesce(
      (select array_agg(g.name order by lower(g.name), g.id)
         from public.tags g where g.id = any (c.tag_ids) and g.deleted_at is null),
      '{}'
    )
  from candidates c
  left join public.tasks p on p.id = c.parent_id and p.id <> c.id and p.deleted_at is null
  left join public.lists l on l.id = c.list_id and l.deleted_at is null
  where not exists (
    select 1 from unnest(v_words) q
    where not exists (select 1 from unnest(c.all_words) w where starts_with(w, q))
  )
  order by
    not exists (
      select 1 from unnest(v_words) q
      where not exists (select 1 from unnest(c.title_words) w where starts_with(w, q))
    ) desc,
    c.completed_at desc,
    c.id
  limit v_limit;
end;
$$;

create or replace function public.agent_search_tasks(p_owner uuid, p_query text, p_include_completed boolean default false, p_limit integer default 50)
returns table (id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_words text[] := sync.search_words(p_query);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if cardinality(v_words) = 0 or length(array_to_string(v_words, '')) < 2 then
    return;
  end if;

  return query
  with candidates as (
    select
      t.id,
      t.completed_at,
      t.captured_at,
      sync.search_words(t.title) as title_words,
      sync.search_words(concat_ws(' ',
        t.title,
        t.raw_input,
        t.notes,
        (select string_agg(a.name, ' ') from public.task_attachments a
           where a.task_id = t.id and a.removed_at is null and a.purged_at is null),
        array_to_string(t.keywords, ' '),
        (select string_agg(i ->> 'text', ' ')
           from jsonb_array_elements(case when jsonb_typeof(t.checklist) = 'array' then t.checklist else '[]'::jsonb end) as i),
        (select string_agg(g.name, ' ') from public.tags g where g.id = any (t.tag_ids) and g.deleted_at is null),
        (select l.name from public.lists l where l.id = t.list_id and l.deleted_at is null)
      )) as all_words
    from public.tasks t
    where t.owner_id = p_owner
      and t.deleted_at is null
      and (p_include_completed or t.completed_at is null)
  )
  select c.id
  from candidates c
  where not exists (
    select 1 from unnest(v_words) q
    where not exists (select 1 from unnest(c.all_words) w where starts_with(w, q))
  )
  order by
    not exists (
      select 1 from unnest(v_words) q
      where not exists (select 1 from unnest(c.title_words) w where starts_with(w, q))
    ) desc,
    c.completed_at is not null,
    c.completed_at desc nulls first,
    c.captured_at desc,
    c.id
  limit v_limit;
end;
$$;

-- --- The one write entry point, now with attachments -----------------------------------------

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
  v_attachment_ids uuid[] := '{}';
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
      when 'task_attachment' then v_attachment_ids := v_attachment_ids || sync.apply_task_attachment_change(change);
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
    'weekly_review', coalesce((select jsonb_agg(to_jsonb(w)) from public.weekly_reviews w where w.id = any (v_review_ids)), '[]'),
    'task_attachment', coalesce((select jsonb_agg(to_jsonb(a)) from public.task_attachments a where a.id = any (v_attachment_ids)), '[]')
  );
end;
$$;
