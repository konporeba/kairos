-- S-21 phase 3: saving an AI breakdown (FR-009). The owner edits Claude's proposed steps on the
-- device and saves them here, online; the device then syncs them in.
--
-- * public.save_breakdown(task, steps, model): the steps become subtasks of the task, or, when
--   the task is itself a subtask, siblings under its live parent (subtasks are one level deep).
--   A subtask whose parent was deleted shows as top-level on the device: its steps are saved
--   top-level too (no parent, in its own list), never two levels deep.
--   They go into the parent's list; each step is { title, due_date? } (the device dates the
--   first step with the task's due date). At most 10 steps, titles 1 to 500 characters.
-- * With a model, the steps are the AI's: their fields are stamped 'ai' and each is logged in
--   ai_changes as 'created' (applied, one batch per save), so AI activity lists them and Undo
--   deletes those the owner has not worked on since. With no model (the AI was unavailable and
--   the owner wrote the steps), they are the owner's and nothing is logged.
-- * Only the owner's own live, open task; the definer writes ai_changes, which the device may
--   not. Steps are captured a millisecond apart so they list in the order given. Returns the
--   new tasks' ids, in order, for the device's Undo.
-- Not destructive: adds one function.

create function public.save_breakdown(p_task uuid, p_steps jsonb, p_model text default null)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_task public.tasks;
  v_parent uuid;
  v_list uuid;
  v_model text := nullif(btrim(left(coalesce(p_model, ''), 100)), '');
  v_source jsonb;
  v_batch uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_at timestamptz;
  v_step jsonb;
  v_title text;
  v_due date;
  v_id uuid;
  v_fields text[];
  v_n integer := 0;
  v_ids uuid[] := '{}';
begin
  if v_owner is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select * into v_task from public.tasks t
  where t.id = p_task and t.owner_id = v_owner and t.deleted_at is null and t.completed_at is null;
  if not found then
    raise exception 'no such open task' using errcode = 'P0002';
  end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 10 then
    raise exception 'steps must be an array of 1 to 10 steps' using errcode = '22023';
  end if;

  -- A subtask's steps go beside it, under its live parent; with its parent gone, at top level.
  if v_task.parent_id is null then
    v_parent := p_task;
  elsif exists (
    select 1 from public.tasks p where p.id = v_task.parent_id and p.owner_id = v_owner and p.deleted_at is null
  ) then
    v_parent := v_task.parent_id;
  else
    v_parent := null;
  end if;
  if v_parent is null then
    v_list := v_task.list_id;
  else
    select t.list_id into v_list from public.tasks t where t.id = v_parent;
  end if;
  v_source := to_jsonb(case when v_model is null then 'owner' else 'ai' end);

  for v_step in select e from jsonb_array_elements(p_steps) as e loop
    v_title := case when jsonb_typeof(v_step -> 'title') = 'string'
                    then btrim(regexp_replace(v_step ->> 'title', '\s+', ' ', 'g')) end;
    if v_title is null or length(v_title) not between 1 and 500 then
      raise exception 'each step needs a title of 1 to 500 characters' using errcode = '22023';
    end if;
    v_due := sync.date_or_null(v_step ->> 'due_date');
    v_at := v_now + make_interval(secs => v_n / 1000.0);
    v_id := gen_random_uuid();
    v_fields := array['title', 'raw_input', 'captured_at']
      || case when v_parent is not null then array['parent_id'] else '{}'::text[] end
      || case when v_list is not null then array['list_id'] else '{}'::text[] end
      || case when v_due is not null then array['due_date'] else '{}'::text[] end;

    -- Saved as already sorted (like a repeat copy): the steps carry the parent's list, and the
    -- AI sort must not move them away from it.
    insert into public.tasks (id, owner_id, title, raw_input, captured_at, parent_id, list_id, due_date, ai_sorted_at, field_edited_at, field_source)
    values (
      v_id, v_owner, v_title, v_title, v_at, v_parent, v_list, v_due, v_now,
      (select jsonb_object_agg(f, to_jsonb(v_at)) from unnest(v_fields) f),
      (select jsonb_object_agg(f, v_source) from unnest(v_fields) f)
    );

    if v_model is not null then
      insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id)
      values (v_owner, v_id, 'created', null,
              jsonb_build_object('title', v_title, 'due_date', v_due, 'waiting_for', null),
              v_model, 'applied', v_batch);
    end if;
    v_ids := v_ids || v_id;
    v_n := v_n + 1;
  end loop;
  return v_ids;
end;
$$;
comment on function public.save_breakdown(uuid, jsonb, text) is 'S-21: saves an edited breakdown as subtasks (siblings for a subtask); logged as one AI batch when a model is given.';
revoke execute on function public.save_breakdown(uuid, jsonb, text) from public, anon, service_role;
grant execute on function public.save_breakdown(uuid, jsonb, text) to authenticated;
