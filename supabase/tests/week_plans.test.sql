-- S-09 phase 2: the owner's last week-plan approval syncs through apply_changes; one row per
-- owner, merged per field, the owner's alone (never the AI's), each owner sees only their own.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

select ok((select relrowsecurity from pg_class where oid = 'public.week_plans'::regclass), 'week_plans has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- The first change creates the row; arrays are cleaned to uuid sets.
select is(
  (select jsonb_array_length(r -> 'week_plan') from public.apply_changes('[
     {"id": "c9000000-0000-4000-8000-000000000001", "entity": "week_plan", "row_id": "11111111-1111-4111-8111-111111111111",
      "edited_at": "2026-12-23T18:00:00Z", "source": "owner",
      "fields": {"first_day": "2026-12-24", "approved_at": "2026-12-23T18:00:00Z",
                 "task_ids": ["d1000000-0000-4000-8000-000000000002", "not-a-uuid", "d1000000-0000-4000-8000-000000000001", "d1000000-0000-4000-8000-000000000002"],
                 "left_out": "nonsense"}}
   ]'::jsonb) as r),
  1,
  'a week plan change returns the week plan row'
);

select results_eq(
  $$ select id::text, first_day::text, approved_at is not null, task_ids::text[], left_out::text[] from public.week_plans $$,
  $$ values ('11111111-1111-4111-8111-111111111111', '2026-12-24', true,
             array['d1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001'], '{}'::text[]) $$,
  'the row id is the owner id; non-uuids and repeats are dropped; a non-array is empty'
);

-- Per field: a later stamp wins, an older one is ignored, a replay changes nothing.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c9000000-0000-4000-8000-000000000002", "entity": "week_plan", "row_id": "11111111-1111-4111-8111-111111111111",
        "edited_at": "2026-12-23T19:00:00Z", "source": "owner",
        "fields": {"left_out": ["d1000000-0000-4000-8000-000000000003"]}},
       {"id": "c9000000-0000-4000-8000-000000000003", "entity": "week_plan", "row_id": "11111111-1111-4111-8111-111111111111",
        "edited_at": "2026-12-23T17:00:00Z", "source": "owner",
        "fields": {"first_day": "2026-12-01", "task_ids": []}}
     ]'::jsonb) $$,
  'a later and an older change run'
);

select results_eq(
  $$ select first_day::text, cardinality(task_ids), left_out::text[] from public.week_plans $$,
  $$ values ('2026-12-24', 2, array['d1000000-0000-4000-8000-000000000003']) $$,
  'the later left_out applies; the older first_day and task_ids are ignored'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c9000000-0000-4000-8000-000000000004", "entity": "week_plan", "row_id": "11111111-1111-4111-8111-111111111111",
        "edited_at": "2026-12-23T19:00:00Z", "source": "owner", "fields": {"left_out": []}}
     ]'::jsonb) $$,
  'a replay with the same stamp runs'
);

select is(
  (select cardinality(left_out) from public.week_plans),
  1,
  'a replay (equal stamp) changes nothing'
);

select is(
  (select field_source ->> 'left_out' from public.week_plans),
  'owner',
  'field sources are stamped'
);

-- Refused: another owner's row, an AI change, an unknown field.
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c9000000-0000-4000-8000-000000000005", "entity": "week_plan", "row_id": "22222222-2222-4222-8222-222222222222",
        "edited_at": "2026-12-23T20:00:00Z", "source": "owner", "fields": {"first_day": "2026-12-24"}}
     ]'::jsonb) $$,
  '42501',
  'a week plan change must name the signed-in owner',
  'another owner''s week plan cannot be changed'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c9000000-0000-4000-8000-000000000006", "entity": "week_plan", "row_id": "11111111-1111-4111-8111-111111111111",
        "edited_at": "2026-12-23T20:00:00Z", "source": "ai", "fields": {"left_out": []}}
     ]'::jsonb) $$,
  '22023',
  'the AI may not change the week plan',
  'the AI never writes the week plan'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c9000000-0000-4000-8000-000000000007", "entity": "week_plan", "row_id": "11111111-1111-4111-8111-111111111111",
        "edited_at": "2026-12-23T20:00:00Z", "source": "owner", "fields": {"pins": {}}}
     ]'::jsonb) $$,
  '22023',
  'unknown week plan field: pins',
  'unknown fields are refused'
);

-- The other owner sees nothing, and deleting is not allowed (no delete policy).
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is((select count(*)::int from public.week_plans), 0, 'another owner sees no week plan');

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
delete from public.week_plans;
select is((select count(*)::int from public.week_plans), 1, 'the owner cannot delete the row (no delete policy)');

select * from finish();
rollback;
