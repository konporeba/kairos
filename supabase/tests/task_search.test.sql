-- S-23 phase 2: search_completed_tasks. The caller's completed tasks older than 6 days, every
-- query word a word prefix, accents ignored (the same cases as src/lib/__tests__/search.test.ts).
begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

insert into public.lists (id, owner_id, name, deleted_at) values
  ('a0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Dom', null),
  ('a0000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Ogród', now() - interval '20 days');

insert into public.tags (id, owner_id, name, deleted_at) values
  ('b0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'klient', null),
  ('b0000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'stary', now() - interval '20 days'),
  ('b0000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'Anna', null);

create function pg_temp.task(
  id text, title text, completed interval default interval '10 days', raw text default null,
  deleted boolean default false, list text default null, tags text[] default '{}', parent text default null,
  keywords text[] default '{}', checklist jsonb default '[]', owner text default '11111111-1111-4111-8111-111111111111'
) returns void language sql as $$
  insert into public.tasks (id, owner_id, title, raw_input, captured_at, completed_at, deleted_at, list_id, tag_ids, parent_id, keywords, checklist)
  values (id::uuid, owner::uuid, title, coalesce(raw, title), now() - interval '90 days',
          case when completed is null then null else now() - completed end,
          case when deleted then now() - interval '9 days' end,
          list::uuid, tags::uuid[], parent::uuid, keywords, checklist)
$$;

select pg_temp.task('c0000000-0000-4000-8000-000000000001', 'Umówić serwis piecyka gazowego');
select pg_temp.task('c0000000-0000-4000-8000-000000000002', 'Kupić żółty papier');
select pg_temp.task('c0000000-0000-4000-8000-000000000003', 'Wyjazd do Łódź');
select pg_temp.task('c0000000-0000-4000-8000-000000000004', 'Faktura dla X', interval '12 days', tags => '{b0000000-0000-4000-8000-000000000001}');
select pg_temp.task('c0000000-0000-4000-8000-000000000005', 'Zrobić przelew', interval '11 days', raw => 'przelew', checklist => '[{"id":"i","text":"Faktura VAT","done":true}]');
select pg_temp.task('c0000000-0000-4000-8000-000000000006', 'Faktura recent', interval '3 days');
select pg_temp.task('c0000000-0000-4000-8000-000000000007', 'Faktura open', null);
select pg_temp.task('c0000000-0000-4000-8000-000000000008', 'Faktura deleted', deleted => true);
select pg_temp.task('c0000000-0000-4000-8000-000000000009', 'Faktura other owner', owner => '22222222-2222-4222-8222-222222222222');
select pg_temp.task('c0000000-0000-4000-8000-000000000010', 'Podlać kwiaty', list => 'a0000000-0000-4000-8000-000000000001',
  tags => '{b0000000-0000-4000-8000-000000000002,b0000000-0000-4000-8000-000000000003}', parent => 'c0000000-0000-4000-8000-000000000001');
select pg_temp.task('c0000000-0000-4000-8000-000000000011', 'Skosić trawę', list => 'a0000000-0000-4000-8000-000000000002');
select pg_temp.task('c0000000-0000-4000-8000-000000000012', 'Zapłacić', keywords => '{podatki}');
select pg_temp.task('c0000000-0000-4000-8000-000000000013', 'Odpisać na e-mail');
-- 55 old matches, for the cap.
select pg_temp.task(gen_random_uuid()::text, 'Raport ' || n, interval '30 days') from generate_series(1, 55) as n;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

create function pg_temp.found(q text) returns setof uuid language sql as $$
  select id from public.search_completed_tasks(q)
$$;

select results_eq($$ select pg_temp.found('piecyk gaz') $$, $$ values ('c0000000-0000-4000-8000-000000000001'::uuid) $$, 'Polish inflection by word prefixes');
select results_eq($$ select pg_temp.found('zolty') $$, $$ values ('c0000000-0000-4000-8000-000000000002'::uuid) $$, 'accents ignored: zolty finds żółty');
select results_eq($$ select pg_temp.found('LODZ') $$, $$ values ('c0000000-0000-4000-8000-000000000003'::uuid) $$, 'ł and case folded: LODZ finds Łódź');
select results_eq($$ select pg_temp.found('łódź') $$, $$ values ('c0000000-0000-4000-8000-000000000003'::uuid) $$, 'the query folds too');
select is_empty($$ select pg_temp.found('aktura') $$, 'word starts only, not the middle of a word');
select results_eq($$ select pg_temp.found('mail') $$, $$ values ('c0000000-0000-4000-8000-000000000013'::uuid) $$, 'punctuation splits words');
select is_empty($$ select pg_temp.found('piecyk woda') $$, 'every word is needed');

select results_eq(
  $$ select pg_temp.found('faktura') $$,
  $$ values ('c0000000-0000-4000-8000-000000000004'::uuid), ('c0000000-0000-4000-8000-000000000005'::uuid) $$,
  'title hit before checklist hit; open, recent (3 days), deleted and other owner''s tasks left out'
);
select results_eq($$ select pg_temp.found('faktura klient') $$, $$ values ('c0000000-0000-4000-8000-000000000004'::uuid) $$, 'words may come from title and tag name');
select results_eq($$ select pg_temp.found('podat') $$, $$ values ('c0000000-0000-4000-8000-000000000012'::uuid) $$, 'keywords match');
select results_eq($$ select pg_temp.found('dom') $$, $$ values ('c0000000-0000-4000-8000-000000000010'::uuid) $$, 'a live list name matches');
select is_empty($$ select pg_temp.found('ogrod') $$, 'a deleted list''s name does not match');
select is_empty($$ select pg_temp.found('stary') $$, 'a deleted tag''s name does not match');

select results_eq(
  $$ select parent_title, list_name, tag_names from public.search_completed_tasks('podlac') $$,
  $$ values ('Umówić serwis piecyka gazowego'::text, 'Dom'::text, array['Anna']::text[]) $$,
  'parent title, live list name and live tag names are returned'
);
select is((select count(*)::int from public.search_completed_tasks('raport')), 50, 'at most 50 rows');
select is((select count(*)::int from public.search_completed_tasks('raport', 5)), 5, 'a smaller limit is kept');
select is((select count(*)::int from public.search_completed_tasks('raport', 500)), 50, 'a larger limit is capped at 50');
select is_empty($$ select pg_temp.found('r') $$, 'a one-letter query finds nothing');
select is_empty($$ select pg_temp.found(' — ') $$, 'a query without words finds nothing');

select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select results_eq($$ select pg_temp.found('faktura') $$, $$ values ('c0000000-0000-4000-8000-000000000009'::uuid) $$, 'the other owner sees only their own');

reset role;
set local role anon;
select throws_ok($$ select * from public.search_completed_tasks('faktura') $$, '42501', null, 'anon may not call it');
select throws_ok($$ select sync.search_words('faktura') $$, '42501', null, 'anon may not call the helper');

select * from finish();
rollback;
