-- S-04 review fixes (migration 20261219120000): owner beats AI (F3), stale suggestions close
-- (F2), claims are released (F4), exhausted tasks retry daily and are counted (F5), server-only
-- columns (F7), what counts as a correction (F9), the tags Jev sees (F10).
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

insert into auth.users (id, aud, role, email) values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select public.apply_changes('[
  {"id": "c9000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T09:00:00Z", "source": "owner",
   "fields": {"title": "call bob", "raw_input": "call bob", "captured_at": "2026-12-19T09:00:00Z"}},
  {"id": "c9000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000002",
   "edited_at": "2026-12-19T09:00:00Z", "source": "owner",
   "fields": {"title": "buy milk", "raw_input": "buy milk", "captured_at": "2026-12-19T09:00:00Z"}},
  {"id": "c9000000-0000-4000-8000-000000000003", "entity": "list", "row_id": "a9000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T09:00:00Z", "source": "owner", "fields": {"name": "Work"}},
  {"id": "c9000000-0000-4000-8000-000000000004", "entity": "list", "row_id": "a9000000-0000-4000-8000-000000000002",
   "edited_at": "2026-12-19T09:00:00Z", "source": "owner", "fields": {"name": "Home"}}
]'::jsonb);
reset role;

-- The AI sets the list and the title of task 1 (stamped now, i.e. after anything the device sends below).
select public.apply_ai_sort('11111111-1111-4111-8111-111111111111', 'e9000000-0000-4000-8000-000000000001',
  '[{"field": "list_id", "kind": "applied", "value": "a9000000-0000-4000-8000-000000000001", "confidence": 0.95, "model": "jev"},
    {"field": "title", "kind": "applied", "value": "Call Bob", "confidence": null, "model": "claude"}]'::jsonb);

-- F3: an owner change made earlier (offline) but arriving now beats the AI's list.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select public.apply_changes('[
  {"id": "c9000000-0000-4000-8000-000000000010", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T09:05:00Z", "source": "owner",
   "fields": {"list_id": "a9000000-0000-4000-8000-000000000002"}}
]'::jsonb);
-- F3: but the capture itself, re-sent, does not undo the AI's title fix.
select public.apply_changes('[
  {"id": "c9000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T09:00:00Z", "source": "owner",
   "fields": {"title": "call bob", "raw_input": "call bob", "captured_at": "2026-12-19T09:00:00Z"}}
]'::jsonb);
reset role;

select results_eq(
  $$ select list_id::text, field_source ->> 'list_id', title from public.tasks where id = 'e9000000-0000-4000-8000-000000000001' $$,
  $$ values ('a9000000-0000-4000-8000-000000000002', 'owner', 'Call Bob') $$,
  'an older owner edit beats the AI''s list; a re-sent capture keeps the AI''s title fix');

-- F2: a suggestion on task 2's list closes when the owner sets the list to something else.
select public.apply_ai_sort('11111111-1111-4111-8111-111111111111', 'e9000000-0000-4000-8000-000000000002',
  '[{"field": "list_id", "kind": "suggested", "value": "a9000000-0000-4000-8000-000000000001", "confidence": 0.7, "model": "jev"},
    {"field": "important", "kind": "suggested", "value": true, "confidence": 0.7, "model": "jev"}]'::jsonb);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select public.apply_changes('[
  {"id": "c9000000-0000-4000-8000-000000000020", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000002",
   "edited_at": "2026-12-19T10:00:00Z", "source": "owner",
   "fields": {"list_id": "a9000000-0000-4000-8000-000000000002", "important": true}}
]'::jsonb);
reset role;
select results_eq(
  $$ select field, status from public.ai_changes where row_id = 'e9000000-0000-4000-8000-000000000002' and kind = 'suggested' order by field $$,
  $$ values ('important', 'active'), ('list_id', 'superseded') $$,
  'a suggestion closes when its field moves elsewhere; one the owner just took stays for "accepted"');

-- F4: release gives the claim back without using an attempt (task 1 counts as sorted here).
update public.tasks set ai_sorted_at = now() where id = 'e9000000-0000-4000-8000-000000000001';
update public.tasks set ai_sorted_at = null where id = 'e9000000-0000-4000-8000-000000000002';
select is((select count(*)::int from public.claim_ai_sort('11111111-1111-4111-8111-111111111111',
  array['e9000000-0000-4000-8000-000000000002']::uuid[], false, 1)), 1, 'claimed');
select public.release_ai_sort('11111111-1111-4111-8111-111111111111', array['e9000000-0000-4000-8000-000000000002']::uuid[]);
select results_eq(
  $$ select ai_sort_started_at is null, ai_sort_attempts from public.tasks where id = 'e9000000-0000-4000-8000-000000000002' $$,
  $$ values (true, 0) $$,
  'a released task is free again and its attempt is given back');
update public.tasks set ai_sort_started_at = now() - interval '150 seconds' where id = 'e9000000-0000-4000-8000-000000000002';
select is((select count(*)::int from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 5)), 0,
  'a claim is held for 3 minutes, longer than a run');

-- F5: out of attempts: counted as waiting, retried a day after the last claim.
update public.tasks set ai_sort_started_at = null, ai_sort_attempts = 5, ai_sort_claimed_at = now() - interval '2 hours'
where id = 'e9000000-0000-4000-8000-000000000002';
select is(public.ai_sort_waiting('11111111-1111-4111-8111-111111111111'), 1, 'a task out of attempts is reported as waiting');
select is((select count(*)::int from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 5)), 0,
  'not retried within a day');
update public.tasks set ai_sort_claimed_at = now() - interval '25 hours' where id = 'e9000000-0000-4000-8000-000000000002';
select is((select count(*)::int from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 5)), 1,
  'retried a day later');
select ok(not has_function_privilege('authenticated', 'public.release_ai_sort(uuid, uuid[])', 'EXECUTE'), 'release is server only');
select ok(not has_function_privilege('authenticated', 'public.ai_sort_waiting(uuid)', 'EXECUTE'), 'the waiting count is server only');

-- F7: the owner cannot write the server-only columns, but can still edit tasks.
select ok(not has_column_privilege('authenticated', 'public.tasks', 'ai_sorted_at', 'UPDATE'), 'ai_sorted_at is server only');
select ok(not has_column_privilege('authenticated', 'public.tasks', 'ai_sort_attempts', 'UPDATE'), 'ai_sort_attempts is server only');
select ok(has_column_privilege('authenticated', 'public.tasks', 'title', 'UPDATE'), 'the owner can still edit titles');

-- F9: an owner edit long after the AI's change is not a correction.
delete from public.ai_changes where owner_id = '11111111-1111-4111-8111-111111111111';
insert into public.ai_changes (owner_id, row_id, field, before, after, kind, created_at)
select '11111111-1111-4111-8111-111111111111', 'e9000000-0000-4000-8000-000000000001', 'list_id', 'null',
       '"a9000000-0000-4000-8000-000000000001"', 'applied', now() - interval '30 days'
from generate_series(1, 3);
select is((select count(*)::int from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111')), 0,
  'a move weeks after the AI''s choice does not raise the bar');
update public.ai_changes set created_at = now() - interval '1 hour'
where owner_id = '11111111-1111-4111-8111-111111111111';
update public.tasks set field_edited_at = field_edited_at || jsonb_build_object('list_id', now())
where id = 'e9000000-0000-4000-8000-000000000001';
select is((select count(*)::int from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111')), 1,
  'changing the AI''s list within days counts as a correction');

-- F10: tags for Jev, most used first; server only.
select ok(not has_function_privilege('authenticated', 'public.ai_sort_tags(uuid, integer)', 'EXECUTE'), 'the tag list for Jev is server only');

select * from finish();
rollback;
