-- S-23 phase 2: search (FR-014) over the history the device no longer holds. The device searches
-- open tasks and those completed in the last 7 days itself (src/lib/search.ts); this read-only
-- call finds the caller's completed tasks older than that, with the same rules: every query word
-- is the start of a word in the task's text (title, capture text, keywords, checklist items, live
-- tag names, live list name), ignoring case and accents. It returns only what the result row shows.
--
-- The window starts 6 days back, not 7: the device drops any id it already shows, so a task near
-- the boundary appears once whichever clock is ahead.

create extension if not exists unaccent with schema extensions;

-- Plain words of a text, as on the device: lower case, accents dropped (ł → l), split on anything
-- that is not a letter or digit, empties dropped. Lowered again after unaccent so "Ł" folds the
-- same whatever the database's ctype. The two-argument unaccent names its dictionary, because
-- search_path is empty here.
create function sync.search_words(p_text text)
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg(distinct w), '{}')
  from unnest(regexp_split_to_array(
    lower(extensions.unaccent('extensions.unaccent'::regdictionary, lower(coalesce(p_text, '')))),
    '[^[:alnum:]]+'
  )) as w
  where w <> '';
$$;

revoke execute on function sync.search_words(text) from public, anon, service_role;
grant execute on function sync.search_words(text) to authenticated;

create function public.search_completed_tasks(p_query text, p_limit integer default 50)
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

comment on function public.search_completed_tasks(text, integer) is
  'S-23: the caller''s completed tasks older than the device keeps (6+ days), matching every query word as a word prefix, accents ignored; title hits first, then most recently completed; at most 50.';

revoke all on function public.search_completed_tasks(text, integer) from public, anon;
grant execute on function public.search_completed_tasks(text, integer) to authenticated;
