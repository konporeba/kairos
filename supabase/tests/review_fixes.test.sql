-- S-02 review fixes: values the device keeps are normalised, never refused (F6); a change to an
-- unknown folder, list or tag without a name is refused instead of creating "Untitled" (F7);
-- names lose the same whitespace as JavaScript's trim() (F9).
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users (id, aud, role, email)
values ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- F6: a fractional duration, a non-uuid tag id and a non-uuid list are normalised.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c6000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-16T10:00:00Z", "source": "ai",
        "fields": {"title": "write report", "raw_input": "write report", "captured_at": "2026-12-16T10:00:00Z",
                   "duration_minutes": 44.6, "list_id": "inbox",
                   "tag_ids": ["", "not-a-uuid", "A1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000001"]}}
     ]'::jsonb) $$,
  'a task with odd values is saved, not refused'
);

select results_eq(
  $$ select duration_minutes, list_id, tag_ids from public.tasks where id = 'e1000000-0000-4000-8000-000000000001' $$,
  $$ values (45, null::uuid, array['a1000000-0000-4000-8000-000000000001']::uuid[]) $$,
  'the duration is rounded, the list is none, tags keep only uuids, each once'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c6000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-16T10:01:00Z", "source": "ai", "fields": {"duration_minutes": 9999999999999}},
       {"id": "c6000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-16T10:01:00Z", "source": "ai", "fields": {"parent_id": "nope"}}
     ]'::jsonb) $$,
  'an out-of-range duration and a non-uuid parent are saved, not refused'
);

select results_eq(
  $$ select duration_minutes, parent_id from public.tasks where id = 'e1000000-0000-4000-8000-000000000001' $$,
  $$ values (null::integer, null::uuid) $$,
  'both become none'
);

-- F7: a change for an unknown row without a name is refused; with a blank name it is "Untitled".
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c6000000-0000-4000-8000-000000000004", "entity": "list", "row_id": "e2000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-16T10:02:00Z", "source": "owner", "fields": {"folder_id": null}}
     ]'::jsonb) $$,
  '22023', 'a new list needs a name',
  'a nameless change to an unknown list is refused'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c6000000-0000-4000-8000-000000000005", "entity": "tag", "row_id": "e3000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-16T10:02:00Z", "source": "owner", "fields": {"deleted_at": null}}
     ]'::jsonb) $$,
  '22023', 'a new tag needs a name',
  'a nameless change to an unknown tag is refused'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c6000000-0000-4000-8000-000000000006", "entity": "folder", "row_id": "e4000000-0000-4000-8000-000000000004",
        "edited_at": "2026-12-16T10:02:00Z", "source": "owner", "fields": {"deleted_at": "2026-12-16T10:02:00Z"}}
     ]'::jsonb) $$,
  '22023', 'a new folder needs a name',
  'a nameless change to an unknown folder is refused'
);

select is(
  (select count(*)::int from public.lists) + (select count(*)::int from public.tags) + (select count(*)::int from public.folders),
  0,
  'no stray "Untitled" rows were created'
);

-- F9: tabs, newlines and non-breaking spaces are trimmed like on the device.
select lives_ok(
  $$ select public.apply_changes(jsonb_build_array(
       jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000007', 'entity', 'list',
         'row_id', 'e5000000-0000-4000-8000-000000000005', 'edited_at', '2026-12-16T10:03:00Z', 'source', 'owner',
         'fields', jsonb_build_object('name', E'\t Work \n')),
       jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000008', 'entity', 'list',
         'row_id', 'e5000000-0000-4000-8000-000000000005', 'edited_at', '2026-12-16T10:04:00Z', 'source', 'owner',
         'fields', jsonb_build_object('name', E' \t'))
     )) $$,
  'a list is created, then renamed to whitespace only'
);

select is(
  (select name from public.lists where id = 'e5000000-0000-4000-8000-000000000005'),
  'Work',
  'the name is trimmed, and a whitespace-only rename keeps it'
);

select * from finish();
rollback;
