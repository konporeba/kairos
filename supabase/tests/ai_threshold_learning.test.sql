-- S-04 phase 3: confidence bars move with the owner's corrections.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, aud, role, email) values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'other@example.com');

insert into public.tasks (id, owner_id, title, raw_input, captured_at) values
  ('e9000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 't', 't', now() - interval '1 day');

select ok(not has_function_privilege('authenticated', 'public.adjust_ai_thresholds(uuid)', 'EXECUTE'),
  'only the server adjusts thresholds');

-- Nothing decided yet: no move, default rows created.
select is((select count(*)::int from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111')), 0, 'no outcomes, no move');
select is((select count(*)::int from public.ai_thresholds where owner_id = '11111111-1111-4111-8111-111111111111'), 5,
  'a row per learnable field group (S-16 added merge)');

-- Two undone list changes: not enough.
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, kind, status, created_at)
select '11111111-1111-4111-8111-111111111111', 'e9000000-0000-4000-8000-000000000001', 'list_id', 'null', 'null', 0.95, 'applied', 'undone',
       now() - make_interval(mins => g)
from generate_series(1, 2) g;
select is((select count(*)::int from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111')), 0, 'two corrections do not move the bar');

-- A third correction: the owner moved the task out of the list the AI chose, soon after.
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, kind, status, created_at)
values ('11111111-1111-4111-8111-111111111111', 'e9000000-0000-4000-8000-000000000001', 'list_id', 'null',
        '"a9000000-0000-4000-8000-000000000001"', 0.95, 'applied', 'active',
        now() - interval '1 hour');
update public.tasks set field_source = '{"list_id": "owner"}', field_edited_at = jsonb_build_object('list_id', now() - interval '30 minutes')
where id = 'e9000000-0000-4000-8000-000000000001';

select results_eq(
  $$ select field_group, auto_before, auto_after from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111') $$,
  $$ values ('list'::text, 0.90::numeric, 0.93::numeric) $$,
  'three corrections raise the list bar by 0.03');
select is((select auto_at from public.ai_thresholds where owner_id = '11111111-1111-4111-8111-111111111111' and field_group = 'list'),
  0.93::numeric, 'the new bar is stored');
select is((select count(*)::int from public.ai_threshold_changes where owner_id = '11111111-1111-4111-8111-111111111111'), 1,
  'the move is logged');
select is((select count(*)::int from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111')), 0,
  'the same corrections do not move it again');
select is((select auto_at from public.ai_thresholds where owner_id = '11111111-1111-4111-8111-111111111111' and field_group = 'tags'),
  0.90::numeric, 'other groups stay');

-- Upper bound.
update public.ai_thresholds set auto_at = 0.97, adjusted_at = null
where owner_id = '11111111-1111-4111-8111-111111111111' and field_group = 'list';
select results_eq(
  $$ select auto_after from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111') $$,
  $$ values (0.98::numeric) $$,
  'the bar never goes above 0.98');

-- 19 of 20 suggestions accepted lower the urgent bar; 18 of 20 do not.
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, kind, status, updated_at)
select '11111111-1111-4111-8111-111111111111', 'e9000000-0000-4000-8000-000000000001', 'urgent', 'null', 'true', 0.8, 'suggested',
       case when g <= 2 then 'dismissed' else 'accepted' end, now()
from generate_series(1, 20) g;
select is((select count(*)::int from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111') where field_group = 'urgent'), 0,
  '18 of 20 accepted do not lower the bar');
update public.ai_changes set status = 'accepted' where field = 'urgent' and status = 'dismissed'
  and id = (select id from public.ai_changes where field = 'urgent' and status = 'dismissed' limit 1);
update public.ai_thresholds set auto_at = 0.82
where owner_id = '11111111-1111-4111-8111-111111111111' and field_group = 'urgent';
select results_eq(
  $$ select auto_after from public.adjust_ai_thresholds('11111111-1111-4111-8111-111111111111') where field_group = 'urgent' $$,
  $$ values (0.80::numeric) $$,
  '19 of 20 accepted lower the bar, never below 0.80');

-- The other owner is untouched.
select is((select count(*)::int from public.ai_thresholds where owner_id = '22222222-2222-4222-8222-222222222222'), 0,
  'another owner''s outcomes and bars are separate');

select * from finish();
rollback;
