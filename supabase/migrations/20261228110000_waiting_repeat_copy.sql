-- S-11 phase 4: a subtask copy the server adds for a repeating task (S-10 review F3) keeps
-- waiting on the same person, with a fresh default follow-up; the count and last date start over.
-- The device does the same for the copies it sends itself.

create or replace function sync.copy_missing_subtasks(p_copy uuid, p_original uuid, p_new_due date, p_at timestamptz)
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
    list_id, tag_ids, parent_id, checklist, keywords, reminders, repeat_of, waiting_for, follow_up_on,
    ai_sorted_at, field_edited_at, field_source
  )
  select
    gen_random_uuid(), s.owner_id, s.title, s.raw_input, p_at, c.due,
    case when c.due is not null then s.due_time end,
    s.important, s.urgent, s.duration_minutes, s.list_id, s.tag_ids, p_copy,
    coalesce((select jsonb_agg(item || '{"done": false}'::jsonb) from jsonb_array_elements(s.checklist) item), '[]'::jsonb),
    s.keywords,
    case when c.due is not null then s.reminders else '[]'::jsonb end,
    s.id,
    s.waiting_for,
    case when s.waiting_for is not null then sync.default_follow_up(c.due) end,
    now(),
    (select coalesce(jsonb_object_agg(k, to_jsonb(p_at)), '{}') from unnest(c.owned) k),
    (select coalesce(jsonb_object_agg(k, to_jsonb(coalesce(s.field_source ->> k, 'owner'))), '{}')
       from unnest(c.owned || array['list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes']) k)
  from public.tasks s
  cross join lateral (
    select
      case when s.due_date is not null and v_old_due is not null and p_new_due is not null
           then s.due_date + (p_new_due - v_old_due) end as due,
      array['title', 'raw_input', 'captured_at', 'parent_id', 'repeat_of']
        || case when s.waiting_for is not null then array['waiting_for', 'follow_up_on'] else array[]::text[] end as owned
  ) c
  where s.parent_id = p_original and s.id <> p_original and s.deleted_at is null
    and not exists (select 1 from public.tasks x where x.repeat_of = s.id and x.deleted_at is null)
  on conflict (repeat_of) where repeat_of is not null and deleted_at is null do nothing;
end;
$$;
