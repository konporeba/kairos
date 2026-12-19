-- S-07 phase 1: work days default to Monday–Friday, sync like the hours, and refuse bad sets.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email)
values
  ('17000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wd-owner@example.com'),
  ('17000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'wd-other@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"17000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- First settings change (hours only): work days take the default.
select public.apply_changes('[
  {"id": "c7000000-0000-4000-8000-000000000001", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T08:00:00Z", "source": "owner", "fields": {"work_end": "16:00"}}
]'::jsonb);
select is((select work_days from public.owner_settings), '{1,2,3,4,5}'::smallint[], 'work days default to Monday-Friday');

select public.apply_changes('[
  {"id": "c7000000-0000-4000-8000-000000000002", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T09:00:00Z", "source": "owner", "fields": {"work_days": [6, 1, 2, 3, 4, 5]}}
]'::jsonb);
select is((select work_days from public.owner_settings), '{1,2,3,4,5,6}'::smallint[], 'a change sets them, stored sorted');

select public.apply_changes('[
  {"id": "c7000000-0000-4000-8000-000000000003", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-19T08:30:00Z", "source": "owner", "fields": {"work_days": [1]}}
]'::jsonb);
select is((select work_days from public.owner_settings), '{1,2,3,4,5,6}'::smallint[], 'an older change loses');
select is((select work_end::text from public.owner_settings), '16:00:00', 'the hours are untouched');

select throws_ok(
  $$ select public.apply_changes('[{"id": "c7000000-0000-4000-8000-000000000010", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"work_days": []}}]'::jsonb) $$,
  '22023', null, 'an empty set is refused'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c7000000-0000-4000-8000-000000000011", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"work_days": [0, 8]}}]'::jsonb) $$,
  '22023', null, 'weekdays outside 1-7 are refused'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c7000000-0000-4000-8000-000000000012", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"work_days": [1, 1]}}]'::jsonb) $$,
  '22023', null, 'a repeated weekday is refused'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c7000000-0000-4000-8000-000000000013", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"work_days": "mon-fri"}}]'::jsonb) $$,
  '22023', null, 'a value that is not an array is refused'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c7000000-0000-4000-8000-000000000014", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"work_days": [1.5]}}]'::jsonb) $$,
  '22023', null, 'a fractional weekday is refused'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c7000000-0000-4000-8000-000000000015", "entity": "setting", "row_id": "17000000-0000-4000-8000-000000000002",
       "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"work_days": [1]}}]'::jsonb) $$,
  '42501', null, 'another owner''s work days cannot be changed'
);

reset role;
select throws_ok(
  $$ update public.owner_settings set work_days = '{1,9}' $$,
  '23514', null, 'the table refuses a bad set written directly'
);

select * from finish();
rollback;
