-- S-02 phase 4: tags sync through apply_changes like lists; a task's tag set is one field,
-- normalised to a set (no duplicates, non-arrays become empty), never rejected.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

select ok((select relrowsecurity from pg_class where oid = 'public.tags'::regclass), 'tags has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- A capture that creates a tag queues the tag first; another tag id is not known yet.
select is(
  (select jsonb_build_array(jsonb_array_length(r -> 'tag'), jsonb_array_length(r -> 'task'))
   from public.apply_changes('[
     {"id": "c4000000-0000-4000-8000-000000000001", "entity": "tag", "row_id": "a1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-15T10:00:00Z", "source": "owner", "fields": {"name": " client "}},
     {"id": "c4000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
      "fields": {"title": "draft offer", "raw_input": "draft offer #client #later", "captured_at": "2026-12-15T10:00:00Z",
                 "tag_ids": ["a1000000-0000-4000-8000-000000000001", "a2000000-0000-4000-8000-000000000002",
                             "a1000000-0000-4000-8000-000000000001"]}}
   ]'::jsonb) as r),
  '[1, 1]'::jsonb,
  'apply_changes takes tags and returns them'
);

select results_eq(
  $$ select t.tag_ids::text[], g.name from public.tasks t, public.tags g
     where t.id = 'd1000000-0000-4000-8000-000000000001' and g.id = 'a1000000-0000-4000-8000-000000000001' $$,
  $$ values (array['a1000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002'], 'client') $$,
  'duplicates are dropped in first-seen order, an unknown tag id is kept; the tag name is trimmed'
);

-- The set is one field: a later edit replaces it whole, an older one is ignored.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c4000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T11:00:00Z", "source": "owner", "fields": {"tag_ids": ["a2000000-0000-4000-8000-000000000002"]}},
       {"id": "c4000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T10:30:00Z", "source": "owner", "fields": {"tag_ids": []}}
     ]'::jsonb) $$,
  'a later and an older tag set run'
);

select is(
  (select tag_ids::text[] from public.tasks where id = 'd1000000-0000-4000-8000-000000000001'),
  array['a2000000-0000-4000-8000-000000000002'],
  'the later set wins whole'
);

-- Not an array: the empty set, not a refusal (a refused change would block the outbox).
select lives_ok(
  $$ select public.apply_changes('[{"id": "c4000000-0000-4000-8000-000000000005", "entity": "task",
       "row_id": "d1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T12:00:00Z", "source": "owner",
       "fields": {"tag_ids": null}}]'::jsonb) $$,
  'a null tag set is not refused'
);

select is(
  (select tag_ids from public.tasks where id = 'd1000000-0000-4000-8000-000000000001'),
  '{}'::uuid[],
  'a null tag set becomes the empty set'
);

-- Rename, AI rename of an owner name, delete.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c4000000-0000-4000-8000-000000000006", "entity": "tag", "row_id": "a1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T12:00:00Z", "source": "owner", "fields": {"name": "Clients", "colour": "teal"}},
       {"id": "c4000000-0000-4000-8000-000000000007", "entity": "tag", "row_id": "a1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T13:00:00Z", "source": "ai", "fields": {"name": "AI name", "deleted_at": "2026-12-15T13:00:00Z"}}
     ]'::jsonb) $$,
  'owner rename and ai change run'
);

select results_eq(
  $$ select name, colour, deleted_at is not null from public.tags where id = 'a1000000-0000-4000-8000-000000000001' $$,
  $$ values ('Clients', 'teal', true) $$,
  'the ai cannot rename an owner-named tag; a delete is a timestamp'
);

select throws_ok(
  $$ select public.apply_changes('[{"id": "c4000000-0000-4000-8000-000000000008", "entity": "tag",
       "row_id": "a1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T14:00:00Z", "fields": {"folder_id": null}}]'::jsonb) $$,
  '22023', null,
  'an unknown tag field is refused'
);

-- Another user sees nothing and cannot take over the ids.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is((select count(*)::int from public.tags), 0, 'another user sees no tags');

select throws_ok(
  $$ select public.apply_changes('[{"id": "c4000000-0000-4000-8000-000000000009", "entity": "tag",
       "row_id": "a1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T15:00:00Z", "fields": {"name": "mine"}}]'::jsonb) $$,
  '23505', null,
  'another user cannot overwrite the owner''s tag'
);

reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is((select count(*)::int from public.tags), 0, 'anon sees no tags');

select * from finish();
rollback;
