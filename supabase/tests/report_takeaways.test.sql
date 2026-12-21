-- S-26 phase 4: report_takeaways. The owner reads their own lines; no client writes any (the
-- report-takeaways function writes them with the server's key).
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

-- As the function writes them.
insert into public.report_takeaways (owner_id, range, section, text, inputs, model) values
  ('11111111-1111-4111-8111-111111111111', 'week', 'completion', '12 done, 3 more than the week before.', '{"done": [9, 12]}', 'claude-haiku-5-5'),
  ('22222222-2222-4222-8222-222222222222', 'week', 'completion', 'Theirs.', '{}', 'claude-haiku-5-5');

select ok((select relrowsecurity from pg_class where oid = 'public.report_takeaways'::regclass), 'report_takeaways has RLS');
select throws_ok(
  $$ insert into public.report_takeaways (owner_id, range, section, text, inputs, model)
     values ('11111111-1111-4111-8111-111111111111', 'week', 'completion', 'Again', '{}', 'm') $$,
  '23505', null, 'one line per range and section'
);
select throws_ok(
  $$ insert into public.report_takeaways (owner_id, range, section, text, inputs, model)
     values ('11111111-1111-4111-8111-111111111111', 'week', 'tags', 'x', '{}', 'm') $$,
  '23514', null, 'only the five sections'
);
select throws_ok(
  $$ insert into public.report_takeaways (owner_id, range, section, text, inputs, model)
     values ('11111111-1111-4111-8111-111111111111', 'month', 'planned', '', '{}', 'm') $$,
  '23514', null, 'no empty line'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select results_eq($$ select text from public.report_takeaways $$, $$ values ('12 done, 3 more than the week before.') $$,
  'the owner reads only their own');
select throws_ok(
  $$ insert into public.report_takeaways (owner_id, range, section, text, inputs, model)
     values ('11111111-1111-4111-8111-111111111111', 'month', 'planned', 'Mine', '{}', 'm') $$,
  '42501', null, 'the owner cannot add one'
);
select throws_ok($$ update public.report_takeaways set text = 'Edited' $$, '42501', null, 'nor change one');
select throws_ok($$ delete from public.report_takeaways $$, '42501', null, 'nor delete one');

reset role;
set local role anon;
select throws_ok($$ select * from public.report_takeaways $$, '42501', null, 'anon reads nothing');

select * from finish();
rollback;
