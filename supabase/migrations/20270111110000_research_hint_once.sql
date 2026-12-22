-- S-28 review F3: the AI sort writes a research hint only on a task that has none, enforced here
-- as well as in ai-sort (mayHint). Otherwise a replaced hint would log a non-null "before", and
-- its Undo (an owner change, which may only clear the hint) would be refused.
-- Redefined from 20270111100000_research_hint.sql; only the hint filter changes. Not destructive.

create or replace function public.apply_ai_sort(p_owner uuid, p_task uuid, p_decisions jsonb, p_batch uuid default null)
returns setof public.ai_changes
language plpgsql
security definer
set search_path = ''
as $$
declare
  ai_fields constant text[] := array['title', 'list_id', 'tag_ids', 'important', 'urgent', 'keywords', 'research_hint'];
  v_batch uuid := coalesce(p_batch, gen_random_uuid());
  v_before jsonb;
  v_after jsonb;
  v_at timestamptz;
  v_applied jsonb := '{}';
  d jsonb;
  v_field text;
begin
  if p_decisions is null or jsonb_typeof(p_decisions) <> 'array' then
    raise exception 'decisions must be a JSON array' using errcode = '22023';
  end if;

  select to_jsonb(t) into v_before
  from public.tasks t
  where t.id = p_task and t.owner_id = p_owner and t.deleted_at is null
  for update;
  if not found then
    raise exception 'no such task for this owner: %', p_task using errcode = 'P0002';
  end if;

  -- S-28: a research hint only on a task the owner has not completed and whose suggestion they
  -- have not dismissed, that has no hint yet, and only as an applied value (never a suggestion).
  select coalesce(jsonb_agg(x.value), '[]') into p_decisions
  from jsonb_array_elements(p_decisions) as x
  where x.value ->> 'field' is distinct from 'research_hint'
     or (x.value ->> 'kind' = 'applied'
         and v_before ->> 'completed_at' is null
         and v_before ->> 'research_dismissed_at' is null
         -- Review F3: never over a hint already there, so Undo (which may only clear) always works.
         and v_before ->> 'research_hint' is null);

  for d in select value from jsonb_array_elements(p_decisions) loop
    v_field := d ->> 'field';
    if v_field is null or not v_field = any (ai_fields) then
      raise exception 'the AI may not set field: %', coalesce(v_field, '(none)') using errcode = '22023';
    end if;
    if coalesce(d ->> 'kind', '') not in ('applied', 'suggested') then
      raise exception 'unknown decision kind: %', coalesce(d ->> 'kind', '(none)') using errcode = '22023';
    end if;
    if d ->> 'kind' = 'applied' then
      v_applied := v_applied || jsonb_build_object(v_field, d -> 'value');
    end if;
  end loop;

  -- Stamp after every edit the task already has (a device clock may run ahead of the server's),
  -- so the AI's change is never ignored as older than the capture it corrects.
  select greatest(now(), coalesce(max(s.value::timestamptz), now()) + interval '1 millisecond')
  into v_at
  from jsonb_each_text(v_before -> 'field_edited_at') as s;

  if v_applied <> '{}' then
    perform sync.apply_task_change(jsonb_build_object(
      'row_id', p_task, 'edited_at', v_at, 'source', 'ai', 'fields', v_applied));
  end if;

  select to_jsonb(t) into v_after from public.tasks t where t.id = p_task;

  for d in select value from jsonb_array_elements(p_decisions) loop
    v_field := d ->> 'field';
    if d ->> 'kind' = 'applied' then
      if v_after -> 'field_source' ->> v_field = 'ai'
         and (v_after -> 'field_edited_at' ->> v_field)::timestamptz = v_at
         and v_before -> v_field is distinct from v_after -> v_field then
        return query
          insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
          values (p_owner, p_task, v_field, v_before -> v_field, v_after -> v_field,
                  (d ->> 'confidence')::numeric, d ->> 'model', 'applied', v_batch)
          returning *;
      end if;
    elsif coalesce(v_after -> 'field_source' ->> v_field, '') <> 'owner'
          and v_after -> v_field is distinct from d -> 'value' then
      update public.ai_changes a set
        status = 'superseded',
        field_edited_at = a.field_edited_at || jsonb_build_object('status', v_at),
        field_source = a.field_source || jsonb_build_object('status', 'ai')
      where a.row_id = p_task and a.field = v_field and a.kind = 'suggested' and a.status = 'active';
      return query
        insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
        values (p_owner, p_task, v_field, v_after -> v_field, d -> 'value',
                (d ->> 'confidence')::numeric, d ->> 'model', 'suggested', v_batch)
        returning *;
    end if;
  end loop;
end;
$$;
