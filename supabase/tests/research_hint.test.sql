-- S-28 phase 4: the AI suggests research (migration 20270111100000_research_hint.sql). The AI sort
-- writes the hint through apply_ai_sort, logged with before/after; the owner may only clear it
-- (as Undo does); the dismissal is the owner's alone; a dismissed or completed task gets no hint.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, aud, role, email) values
  ('28400000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rh-owner@example.com');

insert into public.tasks (id, owner_id, title, raw_input, captured_at, completed_at, field_edited_at, field_source) values
  ('e2840000-0000-4000-8000-000000000001', '28400000-0000-4000-8000-000000000001', 'Serwis piecyka', 'Serwis piecyka', now(), null, '{}', '{}'),
  ('e2840000-0000-4000-8000-000000000002', '28400000-0000-4000-8000-000000000001', 'Buy a kettle', 'Buy a kettle', now(), now(), '{}', '{}'),
  ('e2840000-0000-4000-8000-000000000003', '28400000-0000-4000-8000-000000000001', 'How to descale', 'How to descale', now(), null, '{}', '{}');

-- An AI-sort decision for the hint.
create function pg_temp.hint(p_task uuid, p_value text, p_kind text default 'applied') returns setof public.ai_changes language sql as $$
  select * from public.apply_ai_sort('28400000-0000-4000-8000-000000000001', p_task,
    jsonb_build_array(jsonb_build_object('field', 'research_hint', 'kind', p_kind, 'value', p_value, 'confidence', null, 'model', 'test')))
$$;

-- An owner (or AI) change through the sync path.
create function pg_temp.change(p_task uuid, p_source text, p_fields jsonb) returns uuid language sql as $$
  select sync.apply_task_change(jsonb_build_object('row_id', p_task, 'edited_at', clock_timestamp(), 'source', p_source, 'fields', p_fields))
$$;

select throws_ok(
  $$ update public.tasks set research_hint = 'shopping' where id = 'e2840000-0000-4000-8000-000000000001' $$,
  '23514', null, 'a hint is one of the research kinds'
);

-- --- The AI sort writes it, logged --------------------------------------------------------------

select is(
  (select format('%s → %s', coalesce(before #>> '{}', 'null'), after #>> '{}') from pg_temp.hint('e2840000-0000-4000-8000-000000000001', 'nearby')),
  'null → nearby',
  'the AI sort writes the hint and logs it with before and after'
);
select is((select research_hint from public.tasks where id = 'e2840000-0000-4000-8000-000000000001'), 'nearby', 'the task carries the hint');
select is_empty(
  $$ select 1 from pg_temp.hint('e2840000-0000-4000-8000-000000000001', 'topic') $$,
  'a hint is never replaced by another (review F3)'
);
select is_empty(
  $$ select 1 from pg_temp.hint('e2840000-0000-4000-8000-000000000003', 'topic', 'suggested') $$,
  'a hint is never a suggestion to accept'
);
select is((select research_hint from public.tasks where id = 'e2840000-0000-4000-8000-000000000003'), null, 'so nothing is written');
select is_empty(
  $$ select 1 from pg_temp.hint('e2840000-0000-4000-8000-000000000002', 'products') $$,
  'a completed task gets no hint'
);

-- --- Owner and AI rules -------------------------------------------------------------------------

select throws_ok(
  $$ select pg_temp.change('e2840000-0000-4000-8000-000000000003', 'owner', '{"research_hint": "topic"}') $$,
  '22023', 'only the AI may suggest research', 'the owner cannot set a hint'
);
select throws_ok(
  $$ select pg_temp.change('e2840000-0000-4000-8000-000000000003', 'ai', '{"research_hint": "shopping"}') $$,
  '22023', 'research_hint must be nearby, products or topic', 'nor can anyone set an unknown kind'
);
select pg_temp.change('e2840000-0000-4000-8000-000000000001', 'owner', '{"research_hint": null}');
select is((select research_hint from public.tasks where id = 'e2840000-0000-4000-8000-000000000001'), null, 'the owner may clear the hint, as Undo does');
select throws_ok(
  $$ select pg_temp.change('e2840000-0000-4000-8000-000000000003', 'ai', jsonb_build_object('research_dismissed_at', now())) $$,
  '22023', 'the AI may not dismiss a research suggestion', 'the AI cannot dismiss a suggestion'
);

-- --- A dismissed task gets no hint --------------------------------------------------------------

select pg_temp.change('e2840000-0000-4000-8000-000000000003', 'owner', jsonb_build_object('research_dismissed_at', now()));
select is_empty(
  $$ select 1 from pg_temp.hint('e2840000-0000-4000-8000-000000000003', 'topic') $$,
  'a task whose suggestion the owner dismissed gets no new hint'
);
select is((select research_hint from public.tasks where id = 'e2840000-0000-4000-8000-000000000003'), null, 'and keeps none');

select * from finish();
rollback;
