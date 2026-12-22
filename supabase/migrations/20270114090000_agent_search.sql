-- S-18 phase 3: search for the owner's AI tools (kairos-mcp's search_tasks). The S-23 rules
-- (migration 20270112090000): every query word is the start of a word in the task's text (title,
-- capture text, keywords, checklist items, live tag names, live list name), ignoring case and
-- accents; title hits first. Unlike public.search_completed_tasks (the device's, for old
-- completed tasks, by auth.uid()), this one is for the service role with an explicit owner and
-- covers open tasks, plus completed ones when asked. Read-only; not destructive.

create function public.agent_search_tasks(p_owner uuid, p_query text, p_include_completed boolean default false, p_limit integer default 50)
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

comment on function public.agent_search_tasks(uuid, text, boolean, integer) is
  'S-18, server only (kairos-mcp): the owner''s live tasks matching every query word as a word prefix (S-23 rules), open first, at most 100.';

revoke all on function public.agent_search_tasks(uuid, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.agent_search_tasks(uuid, text, boolean, integer) to service_role;
