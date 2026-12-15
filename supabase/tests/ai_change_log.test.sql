-- S-04 phase 1: the AI change log, keywords, the title rule and F5.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

insert into auth.users (id, aud, role, email) values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'other@example.com');

-- RLS and grants.
select is(
  (select relrowsecurity from pg_class where oid = 'public.ai_changes'::regclass), true, 'ai_changes has RLS');
select is(
  (select relrowsecurity from pg_class where oid = 'public.ai_thresholds'::regclass), true, 'ai_thresholds has RLS');
select ok(not has_table_privilege('authenticated', 'public.ai_changes', 'INSERT'), 'the owner cannot insert log rows');
select ok(not has_column_privilege('authenticated', 'public.ai_changes', 'after', 'UPDATE'), 'the owner cannot rewrite a logged value');
select ok(not has_function_privilege('authenticated', 'public.apply_ai_sort(uuid, uuid, jsonb, uuid)', 'EXECUTE'),
  'only the server may call apply_ai_sort');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- A capture: title, a timed due date and a tag the owner typed.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c7000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-17T09:00:00Z", "source": "owner",
        "fields": {"title": "call bob re invoce", "raw_input": "call bob re invoce #client", "captured_at": "2026-12-17T09:00:00Z",
                   "due_date": "2026-12-19", "due_time": "15:00",
                   "tag_ids": ["a7000000-0000-4000-8000-000000000001"],
                   "keywords": [" Invoice ", "invoice", "", 5, "Bob"]}}
     ]'::jsonb) $$,
  'a capture with keywords is saved');

select is(
  (select keywords from public.tasks where id = 'e7000000-0000-4000-8000-000000000001'),
  array['Invoice', 'Bob'], 'keywords are trimmed, unique ignoring case, strings only');

reset role;

-- The AI sorts it: list applied, tags (owner-set) refused, title corrected, importance suggested.
select is(
  (select count(*)::int from public.apply_ai_sort(
     '11111111-1111-4111-8111-111111111111', 'e7000000-0000-4000-8000-000000000001',
     '[{"field": "list_id", "value": "b7000000-0000-4000-8000-000000000001", "confidence": 0.95, "model": "jev-1.14.0", "kind": "applied"},
       {"field": "tag_ids", "value": [], "confidence": 0.99, "model": "jev-1.14.0", "kind": "applied"},
       {"field": "title", "value": "Call Bob about the invoice", "confidence": null, "model": "claude-haiku-5-5", "kind": "applied"},
       {"field": "important", "value": true, "confidence": 0.8, "model": "jev-1.14.0", "kind": "suggested"},
       {"field": "tag_ids", "value": ["a7000000-0000-4000-8000-000000000002"], "confidence": 0.8, "model": "jev-1.14.0", "kind": "suggested"}]'::jsonb,
     'd7000000-0000-4000-8000-000000000001')),
  3, 'three log rows: list and title applied, importance suggested (none for owner-set tags)');

select results_eq(
  $$ select list_id::text, title, tag_ids::text[], field_source ->> 'title' from public.tasks where id = 'e7000000-0000-4000-8000-000000000001' $$,
  $$ values ('b7000000-0000-4000-8000-000000000001', 'Call Bob about the invoice', array['a7000000-0000-4000-8000-000000000001'], 'ai') $$,
  'the list and the untouched title change; the owner''s tags stay');

select results_eq(
  $$ select field, before, after, kind, status, batch_id::text from public.ai_changes
     where row_id = 'e7000000-0000-4000-8000-000000000001' order by field $$,
  $$ values
     ('important', 'null'::jsonb, 'true'::jsonb, 'suggested', 'active', 'd7000000-0000-4000-8000-000000000001'),
     ('list_id', 'null'::jsonb, '"b7000000-0000-4000-8000-000000000001"'::jsonb, 'applied', 'active', 'd7000000-0000-4000-8000-000000000001'),
     ('title', '"call bob re invoce"'::jsonb, '"Call Bob about the invoice"'::jsonb, 'applied', 'active', 'd7000000-0000-4000-8000-000000000001') $$,
  'each row has before and after values');

-- A newer suggestion for the same field replaces the open one.
select is(
  (select count(*)::int from public.apply_ai_sort(
     '11111111-1111-4111-8111-111111111111', 'e7000000-0000-4000-8000-000000000001',
     '[{"field": "important", "value": false, "confidence": 0.7, "model": "jev-1.14.0", "kind": "suggested"},
       {"field": "list_id", "value": "b7000000-0000-4000-8000-000000000001", "confidence": 0.95, "model": "jev-1.14.0", "kind": "applied"}]'::jsonb)),
  1, 'an unchanged list is not logged again');
select results_eq(
  $$ select status from public.ai_changes where row_id = 'e7000000-0000-4000-8000-000000000001' and field = 'important' order by created_at, status $$,
  $$ values ('active'), ('superseded') $$,
  'the older suggestion is superseded');

select throws_ok(
  $$ select * from public.apply_ai_sort('11111111-1111-4111-8111-111111111111', 'e7000000-0000-4000-8000-000000000001',
       '[{"field": "due_date", "value": null, "kind": "applied"}]'::jsonb) $$,
  '22023', 'the AI may not set field: due_date', 'the AI may not change dates');
select throws_ok(
  $$ select * from public.apply_ai_sort('22222222-2222-4222-8222-222222222222', 'e7000000-0000-4000-8000-000000000001', '[]'::jsonb) $$,
  'P0002', null, 'another owner''s task is refused');

-- Title rule: once the owner edits the title, the AI may not touch it.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c7000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-17T09:00:00Z", "source": "owner",
        "fields": {"title": "fix the sink", "raw_input": "fix the sink", "captured_at": "2026-12-17T09:00:00Z"}},
       {"id": "c7000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-17T09:05:00Z", "source": "owner", "fields": {"title": "fix the kitchen sink"}},
       {"id": "c7000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-17T09:10:00Z", "source": "ai", "fields": {"title": "Fix the kitchen sink"}}
     ]'::jsonb) $$,
  'an AI title change after an owner edit is accepted as a no-op');
select is((select title from public.tasks where id = 'e7000000-0000-4000-8000-000000000002'),
  'fix the kitchen sink', 'an edited title is the owner''s for good');

-- F5: the AI never empties a date whose time the owner set.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c7000000-0000-4000-8000-000000000005", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-17T09:00:00Z", "source": "owner",
        "fields": {"title": "dentist", "raw_input": "dentist", "captured_at": "2026-12-17T09:00:00Z"}},
       {"id": "c7000000-0000-4000-8000-000000000006", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-17T09:01:00Z", "source": "ai", "fields": {"due_date": "2026-12-20", "start_date": "2026-12-19"}},
       {"id": "c7000000-0000-4000-8000-000000000007", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-17T09:02:00Z", "source": "owner", "fields": {"due_time": "10:00", "start_time": "08:00"}},
       {"id": "c7000000-0000-4000-8000-000000000008", "entity": "task", "row_id": "e7000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-17T09:03:00Z", "source": "ai", "fields": {"due_date": null, "start_date": null}}
     ]'::jsonb) $$,
  'an AI date clear over an owner time is accepted');
select results_eq(
  $$ select due_date::text, due_time::text, start_date::text, start_time::text from public.tasks where id = 'e7000000-0000-4000-8000-000000000003' $$,
  $$ values ('2026-12-20', '10:00:00', '2026-12-19', '08:00:00') $$,
  'the dates and the owner''s times stay');

-- The owner reads the log and changes only a row's status.
select is((select count(*)::int from public.ai_changes), 4, 'the owner sees their log rows');

select lives_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'c7000000-0000-4000-8000-000000000009', 'entity', 'ai_change',
       'row_id', (select id from public.ai_changes where field = 'title'),
       'edited_at', '2030-01-01T00:00:00Z', 'source', 'owner', 'fields', jsonb_build_object('status', 'undone')))) $$,
  'the owner marks a change undone');
select is((select status from public.ai_changes where field = 'title'), 'undone', 'its status changes');

select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'c7000000-0000-4000-8000-000000000010', 'entity', 'ai_change',
       'row_id', (select id from public.ai_changes where field = 'title'),
       'edited_at', '2030-01-01T00:01:00Z', 'source', 'owner', 'fields', jsonb_build_object('after', '"x"')))) $$,
  '22023', null, 'the owner cannot change a logged value through sync');

select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'c7000000-0000-4000-8000-000000000011', 'entity', 'ai_change',
       'row_id', (select id from public.ai_changes where field = 'title'),
       'edited_at', '2030-01-01T00:02:00Z', 'source', 'owner', 'fields', jsonb_build_object('status', 'accepted')))) $$,
  '23514', null, 'an applied change cannot be "accepted"');

select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*)::int from public.ai_changes), 0, 'another owner sees none of them');

select * from finish();
rollback;
