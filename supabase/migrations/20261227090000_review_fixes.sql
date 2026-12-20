-- S-10 review fixes (reviews/impl-review.md).
-- F2: the per-minute reminders job purges pg_cron's run history older than a week (pg_cron
--     never does; ~1,440 rows a day would eat into the Free plan's 500 MB).
-- F3: a repeat copy carries over every live subtask of the original, including completed ones
--     the device had already pruned (it keeps completed rows for 7 days): the server adds the
--     subtask copies the device did not send. The device sends its own first, so they win.
-- F5: an AI change for a missing row is skipped quietly only when it carries just the fields a
--     copy's AI half sends; anything else is refused as before.

create function sync.copy_missing_subtasks(p_copy uuid, p_original uuid, p_new_due date, p_at timestamptz)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_old_due date;
begin
  select t.due_date into v_old_due from public.tasks t where t.id = p_original;
  insert into public.tasks (
    id, owner_id, title, raw_input, captured_at, due_date, due_time, important, urgent, duration_minutes,
    list_id, tag_ids, parent_id, checklist, keywords, reminders, repeat_of, ai_sorted_at, field_edited_at, field_source
  )
  select
    gen_random_uuid(), s.owner_id, s.title, s.raw_input, p_at,
    case when s.due_date is not null and v_old_due is not null and p_new_due is not null
         then s.due_date + (p_new_due - v_old_due) end,
    case when s.due_date is not null and v_old_due is not null and p_new_due is not null then s.due_time end,
    s.important, s.urgent, s.duration_minutes, s.list_id, s.tag_ids, p_copy,
    coalesce((select jsonb_agg(item || '{"done": false}'::jsonb) from jsonb_array_elements(s.checklist) item), '[]'::jsonb),
    s.keywords,
    case when s.due_date is not null and v_old_due is not null and p_new_due is not null then s.reminders else '[]'::jsonb end,
    s.id, now(),
    (select coalesce(jsonb_object_agg(k, to_jsonb(p_at)), '{}') from unnest(array['title', 'raw_input', 'captured_at', 'parent_id', 'repeat_of']) k),
    (select coalesce(jsonb_object_agg(k, to_jsonb(coalesce(s.field_source ->> k, 'owner'))), '{}')
       from unnest(array['title', 'raw_input', 'captured_at', 'parent_id', 'repeat_of',
                         'list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes']) k)
  from public.tasks s
  where s.parent_id = p_original and s.id <> p_original and s.deleted_at is null
    and not exists (select 1 from public.tasks c where c.repeat_of = s.id and c.deleted_at is null)
  on conflict (repeat_of) where repeat_of is not null and deleted_at is null do nothing;
end;
$$;

revoke execute on function sync.copy_missing_subtasks(uuid, uuid, date, timestamptz) from public, anon;
grant execute on function sync.copy_missing_subtasks(uuid, uuid, date, timestamptz) to authenticated;

create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'list_id', 'tag_ids', 'parent_id', 'checklist',
    'keywords', 'completed_at', 'deleted_at', 'captured_at', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'repeat_of'
  ];
  v_id uuid := (change ->> 'row_id')::uuid;
  v_edited_at timestamptz := (change ->> 'edited_at')::timestamptz;
  v_source text := coalesce(change ->> 'source', 'owner');
  v_fields jsonb := change -> 'fields';
  v_stamps jsonb;
  v_sources jsonb;
  v_due_time time;
  v_start_time time;
  v_apply jsonb := '{}';
  v_key text;
  v_inserted integer := 0;
begin
  if v_id is null or v_edited_at is null or v_fields is null or jsonb_typeof(v_fields) <> 'object' then
    raise exception 'each change needs row_id, edited_at and a fields object' using errcode = '22023';
  end if;
  if v_source not in ('owner', 'ai') then
    raise exception 'unknown change source: %', v_source using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_fields) loop
    if not v_key = any (allowed) then
      raise exception 'unknown task field: %', v_key using errcode = '22023';
    end if;
  end loop;
  -- S-08: the board status is the owner's alone; the AI never sets it.
  if v_fields ? 'board_status' then
    if v_source = 'ai' then
      raise exception 'the AI may not set board_status' using errcode = '22023';
    end if;
    if coalesce(v_fields ->> 'board_status', '') not in ('todo', 'doing') then
      raise exception 'board_status must be todo or doing' using errcode = '22023';
    end if;
  end if;

  -- S-10: reminders are the owner's alone; the AI never sets them. Odd shapes are cleaned
  -- (sync.reminders), never refused.
  if v_fields ? 'reminders' and v_source = 'ai' then
    raise exception 'the AI may not set reminders' using errcode = '22023';
  end if;

  -- S-10: repeats are the owner's alone.
  if v_source = 'ai' and (v_fields ? 'repeat_rule' or v_fields ? 'repeat_from' or v_fields ? 'repeat_of') then
    raise exception 'the AI may not set repeats' using errcode = '22023';
  end if;
  if v_fields ? 'repeat_from' and coalesce(v_fields ->> 'repeat_from', '') not in ('due', 'completion') then
    raise exception 'repeat_from must be due or completion' using errcode = '22023';
  end if;
  if v_fields ->> 'repeat_rule' is not null
     and not (v_fields ->> 'repeat_rule' like 'DTSTART:%' and v_fields ->> 'repeat_rule' like '%RRULE:FREQ=%') then
    raise exception 'repeat_rule is not a repeat rule' using errcode = '22023';
  end if;

  select t.field_edited_at, t.field_source, t.due_time, t.start_time
  into v_stamps, v_sources, v_due_time, v_start_time
  from public.tasks t
  where t.id = v_id
  for update;

  if not found then
    -- The AI's half of a repeat copy (its list, tags, priority) for a copy skipped as a
    -- duplicate: nothing to apply it to, and nothing for the owner to fix.
    -- Only the fields a copy's AI half carries (review F5): any other AI change for a missing
    -- row is still refused.
    if v_source = 'ai' and not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at')
       and not exists (
         select 1 from jsonb_object_keys(v_fields) k
         where k not in ('list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes')
       ) then
      return v_id;
    end if;
    if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
      raise exception 'a new task needs title, raw_input and captured_at' using errcode = '22023';
    end if;
    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist, keywords,
      completed_at, deleted_at, captured_at, board_status, reminders,
      repeat_rule, repeat_from, repeat_of, ai_sorted_at, field_edited_at, field_source
    ) values (
      v_id,
      auth.uid(),
      v_fields ->> 'title',
      v_fields ->> 'raw_input',
      (v_fields ->> 'due_date')::date,
      case when v_fields ->> 'due_date' is null then null else (v_fields ->> 'due_time')::time end,
      (v_fields ->> 'important')::boolean,
      (v_fields ->> 'urgent')::boolean,
      (v_fields ->> 'start_date')::date,
      case when v_fields ->> 'start_date' is null then null else (v_fields ->> 'start_time')::time end,
      sync.duration(v_fields -> 'duration_minutes'),
      sync.uuid_or_null(v_fields ->> 'list_id'),
      sync.uuid_set(v_fields -> 'tag_ids'),
      nullif(sync.uuid_or_null(v_fields ->> 'parent_id'), v_id),
      sync.checklist(v_fields -> 'checklist'),
      sync.text_set(v_fields -> 'keywords'),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      (v_fields ->> 'captured_at')::timestamptz,
      coalesce(v_fields ->> 'board_status', 'todo'),
      case when v_fields ->> 'due_date' is null then '[]'::jsonb else sync.reminders(v_fields -> 'reminders') end,
      case when v_fields ->> 'due_date' is null then null else v_fields ->> 'repeat_rule' end,
      coalesce(v_fields ->> 'repeat_from', 'due'),
      nullif(sync.uuid_or_null(v_fields ->> 'repeat_of'), v_id),
      -- A copy carries the sorting of the task it repeats: the AI does not sort it again.
      case when sync.uuid_or_null(v_fields ->> 'repeat_of') is null then null else now() end,
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    )
    -- A second live copy of the same task (another device completed it too): skipped quietly.
    on conflict (repeat_of) where repeat_of is not null and deleted_at is null do nothing;
    get diagnostics v_inserted = row_count;
    -- A new top-level copy: carry over the original's live subtasks the device no longer held
    -- (it keeps completed rows for 7 days only). The device sends its own subtask copies first,
    -- so only the missing ones are added here (review F3).
    if v_inserted = 1 and v_fields ->> 'repeat_of' is not null and v_fields ->> 'parent_id' is null then
      perform sync.copy_missing_subtasks(v_id, (v_fields ->> 'repeat_of')::uuid, (v_fields ->> 'due_date')::date, v_edited_at);
    end if;
    return v_id;
  end if;

  -- repeat_of is set when a copy is created, never changed later.
  v_fields := v_fields - 'repeat_of';

  for v_key in select jsonb_object_keys(v_fields) loop
    -- Later edit wins; equal stamp is a replay (no-op); the AI never overwrites the owner,
    -- except a title still exactly as captured (the AI may correct it once; see header).
    -- The owner always beats a value the AI set, whatever the stamps (review F3): an edit made
    -- offline before the AI ran still wins when it arrives. Not the capture itself (stamped at
    -- captured_at): a re-sent capture must not undo the AI's fix of the captured title.
    if (v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz
        or (v_source = 'owner' and coalesce(v_sources ->> v_key, '') = 'ai'
            and v_edited_at > coalesce((v_stamps ->> 'captured_at')::timestamptz, '-infinity')))
       and not (v_source = 'ai' and coalesce(v_sources ->> v_key, '') = 'owner'
                and not (v_key = 'title'
                         and (v_stamps ->> 'title')::timestamptz is not distinct from (v_stamps ->> 'captured_at')::timestamptz)) then
      v_apply := v_apply || jsonb_build_object(v_key, v_fields -> v_key);
    end if;
  end loop;

  -- F5: the AI never empties a date whose time the owner set.
  if v_source = 'ai' then
    if v_apply ? 'due_date' and v_apply ->> 'due_date' is null
       and v_due_time is not null and coalesce(v_sources ->> 'due_time', '') = 'owner' then
      v_apply := v_apply - 'due_date';
    end if;
    if v_apply ? 'start_date' and v_apply ->> 'start_date' is null
       and v_start_time is not null and coalesce(v_sources ->> 'start_time', '') = 'owner' then
      v_apply := v_apply - 'start_date';
    end if;
  end if;

  if v_apply <> '{}' then
    update public.tasks t set
      title        = case when v_apply ? 'title' then v_apply ->> 'title' else t.title end,
      raw_input    = case when v_apply ? 'raw_input' then v_apply ->> 'raw_input' else t.raw_input end,
      due_date     = case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end,
      -- A time only exists with a date: when the merged date is empty, so is the time.
      due_time     = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then null
                       when v_apply ? 'due_time' then (v_apply ->> 'due_time')::time
                       else t.due_time
                     end,
      important    = case when v_apply ? 'important' then (v_apply ->> 'important')::boolean else t.important end,
      urgent       = case when v_apply ? 'urgent' then (v_apply ->> 'urgent')::boolean else t.urgent end,
      start_date   = case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end,
      start_time   = case
                       when (case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end) is null then null
                       when v_apply ? 'start_time' then (v_apply ->> 'start_time')::time
                       else t.start_time
                     end,
      duration_minutes = case when v_apply ? 'duration_minutes' then sync.duration(v_apply -> 'duration_minutes') else t.duration_minutes end,
      list_id      = case when v_apply ? 'list_id' then sync.uuid_or_null(v_apply ->> 'list_id') else t.list_id end,
      tag_ids      = case when v_apply ? 'tag_ids' then sync.uuid_set(v_apply -> 'tag_ids') else t.tag_ids end,
      parent_id    = case when v_apply ? 'parent_id' then nullif(sync.uuid_or_null(v_apply ->> 'parent_id'), v_id) else t.parent_id end,
      checklist    = case when v_apply ? 'checklist' then sync.checklist(v_apply -> 'checklist') else t.checklist end,
      keywords     = case when v_apply ? 'keywords' then sync.text_set(v_apply -> 'keywords') else t.keywords end,
      completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else t.completed_at end,
      deleted_at   = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else t.deleted_at end,
      captured_at  = case when v_apply ? 'captured_at' then (v_apply ->> 'captured_at')::timestamptz else t.captured_at end,
      board_status = case when v_apply ? 'board_status' then v_apply ->> 'board_status' else t.board_status end,
      -- Reminders are relative to the due date: without a date there are none.
      reminders    = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then '[]'::jsonb
                       when v_apply ? 'reminders' then sync.reminders(v_apply -> 'reminders')
                       else t.reminders
                     end,
      -- A repeat steps from the due date: without a date the task does not repeat.
      repeat_rule  = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then null
                       when v_apply ? 'repeat_rule' then v_apply ->> 'repeat_rule'
                       else t.repeat_rule
                     end,
      repeat_from  = case when v_apply ? 'repeat_from' then v_apply ->> 'repeat_from' else t.repeat_from end,
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function jobs.reminders_due(p_heartbeat boolean default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_started timestamptz := clock_timestamp();
  v_heartbeat boolean := coalesce(p_heartbeat, extract(minute from now())::int % 10 = 0);
  v_claimed integer;
  v_retried integer;
  v_url text;
  v_secret text;
begin
  -- Overlapping runs: the second one does nothing.
  if not pg_try_advisory_xact_lock(hashtext('jobs.reminders_due')) then
    return;
  end if;

  if v_heartbeat then
    delete from public.job_runs where job_name = 'reminders' and finished_at < v_now - interval '14 days';
    delete from public.reminder_sends where status <> 'claimed' and claimed_at < v_now - interval '30 days';
    -- pg_cron keeps every run's details and never purges them; a per-minute job adds ~1,440
    -- rows a day (review F2). Keep a week, for every job. Never fail the job over it.
    begin
      delete from cron.job_run_details where end_time < v_now - interval '7 days';
    exception when others then
      null;
    end;
  end if;

  -- Claim the moments that just passed (each once).
  insert into public.reminder_sends (owner_id, task_id, fire_at, claimed_at)
  select t.owner_id, t.id, m.fire_at, v_now
  from public.tasks t
  cross join lateral sync.reminder_moments(t.due_date, t.due_time, t.reminders, sync.owner_time_zone(t.owner_id)) as m(fire_at)
  where t.completed_at is null
    and t.deleted_at is null
    and t.reminders <> '[]'::jsonb
    and t.due_date between (v_now at time zone 'UTC')::date - 8 and (v_now at time zone 'UTC')::date + 8
    and m.fire_at <= v_now
    and m.fire_at > v_now - interval '15 minutes'
  on conflict (task_id, fire_at) do nothing;
  get diagnostics v_claimed = row_count;

  -- Retry claims the sender did not finish; give up after 3 attempts.
  update public.reminder_sends s
     set status = 'failed', finished_at = v_now, detail = coalesce(s.detail, 'Not delivered after 3 attempts')
   where s.status = 'claimed' and s.claimed_at < v_now - interval '5 minutes' and s.attempts >= 3;
  update public.reminder_sends s
     set claimed_at = v_now, attempts = s.attempts + 1
   where s.status = 'claimed' and s.claimed_at < v_now - interval '5 minutes';
  get diagnostics v_retried = row_count;

  if v_claimed + v_retried > 0 then
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_send_reminders_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';
    if v_url is null or v_secret is null then
      insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
      select o.owner_id, 'reminders', 'failed',
             'Not set up: Vault secrets kairos_send_reminders_url and kairos_cron_secret are missing', v_started, clock_timestamp()
      from (select distinct s.owner_id from public.reminder_sends s where s.status = 'claimed') o;
    else
      perform net.http_post(
        url := v_url,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-kairos-cron', v_secret),
        body := jsonb_build_object('sweep', true),
        timeout_milliseconds := 60000
      );
    end if;
  end if;

  if v_heartbeat then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
    select u.id, 'reminders',
           case when f.failed > 0 then 'failed' else 'ok' end,
           case when f.failed > 0
                then f.failed || ' reminder' || case when f.failed = 1 then '' else 's' end || ' not delivered in the last hour'
                else 'Checking reminders every minute' end,
           v_started, clock_timestamp()
    from auth.users u
    cross join lateral (
      select count(*) as failed from public.reminder_sends s
      where s.owner_id = u.id and s.status = 'failed' and s.finished_at > v_now - interval '1 hour'
    ) f;
  end if;
end;
$$;


revoke execute on function jobs.reminders_due(boolean) from public;
