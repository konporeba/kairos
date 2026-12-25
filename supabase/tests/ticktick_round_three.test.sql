-- TickTick-style rework, round three (migration 20270123090000_ticktick_round_three.sql): a list
-- or tag icon syncs like its colour (letters only, anything else clears it); the owner's names
-- for meeting notes sync as a setting, tidied and deduplicated, limited to 8 names of 80
-- characters, and the AI never sets them.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email) values
  ('29000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'r3-owner@example.com');
insert into public.owner_settings (owner_id, field_edited_at, field_source)
values ('29000000-0000-4000-8000-000000000001', '{}', '{}');

select set_config('request.jwt.claims', '{"sub":"29000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

-- --- Icons ------------------------------------------------------------------------------------

select public.apply_changes('[
  {"id": "c2900000-0000-4000-8000-0000000000a1", "entity": "list", "row_id": "e2900000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-01T10:00:00Z", "source": "owner", "fields": {"name": "Work", "icon": "briefcase"}},
  {"id": "c2900000-0000-4000-8000-0000000000a2", "entity": "tag", "row_id": "e2900000-0000-4000-8000-000000000002",
   "edited_at": "2027-01-01T10:00:00Z", "source": "owner", "fields": {"name": "health", "icon": "heart"}}
]'::jsonb);
select is((select icon from public.lists where id = 'e2900000-0000-4000-8000-000000000001'), 'briefcase', 'a new list keeps its icon');
select is((select icon from public.tags where id = 'e2900000-0000-4000-8000-000000000002'), 'heart', 'a new tag keeps its icon');

select public.apply_changes('[
  {"id": "c2900000-0000-4000-8000-0000000000a3", "entity": "list", "row_id": "e2900000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"icon": "target"}},
  {"id": "c2900000-0000-4000-8000-0000000000a4", "entity": "tag", "row_id": "e2900000-0000-4000-8000-000000000002",
   "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"icon": "<script>"}}
]'::jsonb);
select is((select icon from public.lists where id = 'e2900000-0000-4000-8000-000000000001'), 'target', 'a list icon changes like its colour');
select is((select icon from public.tags where id = 'e2900000-0000-4000-8000-000000000002'), null, 'an icon that is not a name clears it');

-- --- The owner's names ------------------------------------------------------------------------

select public.apply_changes('[{"id": "c2900000-0000-4000-8000-0000000000b1", "entity": "setting", "row_id": "29000000-0000-4000-8000-000000000001",
  "edited_at": "2027-01-01T10:00:00Z", "source": "owner", "fields": {"owner_names": ["  Konrad   Poręba ", "konrad poręba", "Konrad", ""]}}]'::jsonb);
select is(
  (select owner_names from public.owner_settings where owner_id = '29000000-0000-4000-8000-000000000001'),
  array['Konrad Poręba', 'Konrad'],
  'the names sync tidied, without blanks or repeats'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2900000-0000-4000-8000-0000000000b2", "entity": "setting", "row_id": "29000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "ai", "fields": {"owner_names": ["Someone"]}}]'::jsonb) $$,
  '22023', 'the AI may not change the owner''s names', 'the AI never sets the owner''s names'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2900000-0000-4000-8000-0000000000b3", "entity": "setting", "row_id": "29000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"owner_names": ["a","b","c","d","e","f","g","h","i"]}}]'::jsonb) $$,
  '22023', 'at most 8 names', 'at most 8 names'
);
select throws_ok(
  format($$ select public.apply_changes('[{"id": "c2900000-0000-4000-8000-0000000000b4", "entity": "setting", "row_id": "29000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"owner_names": ["%s"]}}]'::jsonb) $$, repeat('x', 81)),
  '22023', 'a name must be at most 80 characters', 'a name over 80 characters is refused'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2900000-0000-4000-8000-0000000000b5", "entity": "setting", "row_id": "29000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"owner_names": "Konrad"}}]'::jsonb) $$,
  '22023', 'owner_names must be a list of names', 'the names must be a list'
);

select * from finish();
rollback;
