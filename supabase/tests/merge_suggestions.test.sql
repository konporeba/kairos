-- S-16 phase 1 (migration 20270121090000): the duplicate shortlist, the merge suggestion and
-- the merge bar's learning.
begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

insert into auth.users (id, aud, role, email) values
  ('16000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'merge-owner@example.com'),
  ('16000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'merge-other@example.com');

-- e…01 is the new task; the rest are what it could be the same as.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, completed_at, deleted_at, parent_id, repeat_of) values
  ('e1600000-0000-4000-8000-000000000001', '16000000-0000-4000-8000-000000000001', 'call Anna about the offer', 'call Anna about the offer', now(), null, null, null, null),
  ('e1600000-0000-4000-8000-000000000002', '16000000-0000-4000-8000-000000000001', 'Call Anna re the offer', 'Call Anna re the offer', now() - interval '2 days', null, null, null, null),
  ('e1600000-0000-4000-8000-000000000003', '16000000-0000-4000-8000-000000000001', 'Call Anna about the offer', 'x', now() - interval '3 days', now(), null, null, null),
  ('e1600000-0000-4000-8000-000000000004', '16000000-0000-4000-8000-000000000001', 'Call Anna about the offer', 'x', now() - interval '3 days', null, now(), null, null),
  ('e1600000-0000-4000-8000-000000000006', '16000000-0000-4000-8000-000000000001', 'Buy milk', 'Buy milk', now() - interval '1 day', null, null, null, null),
  ('e1600000-0000-4000-8000-000000000007', '16000000-0000-4000-8000-000000000002', 'call Anna about the offer', 'x', now() - interval '1 day', null, null, null, null),
  ('e1600000-0000-4000-8000-000000000008', '16000000-0000-4000-8000-000000000001', 'Zadzwoń do serwisu piecyka', 'x', now() - interval '1 day', null, null, null, null),
  ('e1600000-0000-4000-8000-000000000009', '16000000-0000-4000-8000-000000000001', 'zadzwon do serwisu', 'zadzwon do serwisu', now(), null, null, null, null);
-- A subtask that reads the same.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, parent_id) values
  ('e1600000-0000-4000-8000-000000000005', '16000000-0000-4000-8000-000000000001', 'Call Anna about the offer', 'x', now() - interval '3 days', 'e1600000-0000-4000-8000-000000000006');
-- A repeat series: …10 was copied from …11, and …12 from …10.
insert into public.tasks (id, owner_id, title, raw_input, captured_at) values
  ('e1600000-0000-4000-8000-000000000011', '16000000-0000-4000-8000-000000000001', 'Water the plants', 'x', now() - interval '14 days');
insert into public.tasks (id, owner_id, title, raw_input, captured_at, repeat_of) values
  ('e1600000-0000-4000-8000-000000000010', '16000000-0000-4000-8000-000000000001', 'Water the plants', 'x', now() - interval '7 days', 'e1600000-0000-4000-8000-000000000011');
insert into public.tasks (id, owner_id, title, raw_input, captured_at, repeat_of) values
  ('e1600000-0000-4000-8000-000000000012', '16000000-0000-4000-8000-000000000001', 'Water the plants', 'x', now(), 'e1600000-0000-4000-8000-000000000010'),
  ('e1600000-0000-4000-8000-000000000013', '16000000-0000-4000-8000-000000000001', 'Water the plants', 'x', now() - interval '20 days', null);

-- --- The shortlist ---------------------------------------------------------------------------

select is(
  (select array_agg(id order by similarity desc) from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001')),
  array['e1600000-0000-4000-8000-000000000002']::uuid[],
  'only the open top-level look-alike of the owner: never itself, a done, deleted or sub task, or another owner''s');
select ok(
  (select similarity >= 0.3 from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001')),
  'the shortlist carries its similarity');
select is(
  (select array_agg(id) from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000009')),
  array['e1600000-0000-4000-8000-000000000008']::uuid[],
  'accents and case do not matter, and a shorter title finds the longer one');
select is(
  (select array_agg(id order by id) from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000012')),
  array['e1600000-0000-4000-8000-000000000013']::uuid[],
  'no task of the same repeat series, however far up or down the chain');
select is(
  (select array_agg(id order by id) from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000011')),
  array['e1600000-0000-4000-8000-000000000013']::uuid[],
  'nor from the first task of a series');
select is(
  (select count(*)::int from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000002')),
  0, 'only an earlier capture: the older task is never offered the newer one');
select is(
  (select count(*)::int from public.merge_candidates('16000000-0000-4000-8000-000000000002', 'e1600000-0000-4000-8000-000000000001')),
  0, 'another owner''s task gives no shortlist');
select is(
  (select count(*)::int from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 0)),
  0, 'the limit is kept');

-- --- The suggestion --------------------------------------------------------------------------

select isnt(
  public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000002', 0.91, 'claude-haiku-5-5'),
  null, 'a merge suggestion is logged');
select is(
  (select jsonb_build_array(field, kind, status, before, after, confidence)
   from public.ai_changes where row_id = 'e1600000-0000-4000-8000-000000000001' and field = 'merge'),
  jsonb_build_array('merge', 'suggested', 'active', null,
    jsonb_build_object('into', 'e1600000-0000-4000-8000-000000000002', 'title', 'Call Anna re the offer'), 0.91),
  'on the new task, naming the task it would merge into');

select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000008', 0.85, 'm');
select is(
  (select jsonb_object_agg(after ->> 'into', status) from public.ai_changes where row_id = 'e1600000-0000-4000-8000-000000000001' and field = 'merge'),
  jsonb_build_object('e1600000-0000-4000-8000-000000000002', 'superseded', 'e1600000-0000-4000-8000-000000000008', 'active'),
  'a newer suggestion replaces the open one');

select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000003', 0.9, 'm')$$,
  '22023', null, 'never into a done task');
select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000005', 0.9, 'm')$$,
  '22023', null, 'never into a subtask');
select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000003', 'e1600000-0000-4000-8000-000000000002', 0.9, 'm')$$,
  '22023', null, 'never on a done task');
select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000007', 0.9, 'm')$$,
  '22023', null, 'never into another owner''s task');
select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 0.9, 'm')$$,
  '22023', null, 'never into itself');

-- "Not the same": the pair is never shortlisted or suggested again, either way round.
update public.ai_changes set status = 'dismissed'
where row_id = 'e1600000-0000-4000-8000-000000000001' and field = 'merge' and status = 'superseded';
select is(
  (select count(*)::int from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001')),
  0, 'a dismissed pair leaves the shortlist');
select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000002', 'e1600000-0000-4000-8000-000000000001', 0.9, 'm')$$,
  '22023', null, 'and is never suggested again, either way round');

-- Only the server calls these.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"16000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  $$select * from public.merge_candidates('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001')$$,
  '42501', null, 'the app cannot read the shortlist');
select throws_ok(
  $$select public.suggest_merge('16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000002', 0.9, 'm')$$,
  '42501', null, 'nor write a suggestion');
reset role;

-- --- Learning the merge bar ------------------------------------------------------------------

delete from public.ai_changes where owner_id = '16000000-0000-4000-8000-000000000001';
-- Three "Not the same" among the last ten raise the bar by 0.03.
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, kind, status, model, updated_at)
select '16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'merge', 'null',
       jsonb_build_object('into', 'e1600000-0000-4000-8000-000000000002'), 0.85, 'suggested',
       case when g <= 3 then 'dismissed' else 'accepted' end, 'm', now() - make_interval(mins => g)
from generate_series(1, 6) g;
select is(
  (select jsonb_build_array(field_group, auto_before, auto_after) from public.adjust_ai_thresholds('16000000-0000-4000-8000-000000000001')),
  jsonb_build_array('merge', 0.80, 0.83),
  'three dismissed merges raise the merge bar, logged with before and after');

-- Nine of ten merged since then lower it (the clock moved on: now() is fixed in a transaction).
delete from public.ai_changes where owner_id = '16000000-0000-4000-8000-000000000001';
update public.ai_thresholds set adjusted_at = now() - interval '1 hour'
where owner_id = '16000000-0000-4000-8000-000000000001' and field_group = 'merge';
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, kind, status, model, updated_at)
select '16000000-0000-4000-8000-000000000001', 'e1600000-0000-4000-8000-000000000001', 'merge', 'null',
       jsonb_build_object('into', 'e1600000-0000-4000-8000-000000000002'), 0.85, 'suggested',
       case when g = 1 then 'dismissed' else 'accepted' end, 'm', now() - make_interval(secs => g)
from generate_series(1, 10) g;
select is(
  (select jsonb_build_array(field_group, auto_before, auto_after) from public.adjust_ai_thresholds('16000000-0000-4000-8000-000000000001')),
  jsonb_build_array('merge', 0.83, 0.80),
  'nine of ten merged lower it again');

select * from finish();
rollback;
