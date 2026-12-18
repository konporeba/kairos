-- S-05 phase 1: settings (hours), meetings and day plans sync through apply_changes; each owner
-- sees only their own rows.
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

select ok((select relrowsecurity from pg_class where oid = 'public.meetings'::regclass), 'meetings has RLS');
select ok((select relrowsecurity from pg_class where oid = 'public.day_plans'::regclass), 'day_plans has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- Settings: the first change creates the row with defaults, the changed field wins.
select is(
  (select jsonb_array_length(r -> 'setting') from public.apply_changes('[
     {"id": "c5000000-0000-4000-8000-000000000001", "entity": "setting", "row_id": "11111111-1111-4111-8111-111111111111",
      "edited_at": "2026-12-19T08:00:00Z", "source": "owner", "fields": {"work_end": "16:30"}}
   ]'::jsonb) as r),
  1,
  'a setting change returns the settings row'
);

select results_eq(
  $$ select id::text, work_start::text, work_end::text, best_start::text, best_end::text, time_zone
     from public.owner_settings $$,
  $$ values ('11111111-1111-4111-8111-111111111111', '08:00:00', '16:30:00', '08:00:00', '11:00:00', 'Europe/Warsaw') $$,
  'defaults 08:00-17:00 and 08:00-11:00, the changed end applied; id is the owner id'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000002", "entity": "setting", "row_id": "11111111-1111-4111-8111-111111111111",
        "edited_at": "2026-12-19T07:00:00Z", "source": "owner", "fields": {"work_end": "18:00", "best_end": "10:00"}}
     ]'::jsonb) $$,
  'an older settings change runs'
);

select results_eq(
  $$ select work_end::text, best_end::text from public.owner_settings $$,
  $$ values ('16:30:00', '10:00:00') $$,
  'per field: the older work_end is ignored, the first best_end applies'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000003", "entity": "setting", "row_id": "22222222-2222-4222-8222-222222222222",
        "edited_at": "2026-12-19T09:00:00Z", "source": "owner", "fields": {"work_end": "12:00"}}
     ]'::jsonb) $$,
  '42501',
  'a setting change must name the signed-in owner',
  'another owner''s settings cannot be changed'
);

-- Meetings.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000004", "entity": "meeting", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-19T08:00:00Z", "source": "owner",
        "fields": {"plan_date": "2026-12-19", "starts_at": "10:00", "ends_at": "11:00", "title": "  Standup  ", "source": "screenshot"}},
       {"id": "c5000000-0000-4000-8000-000000000005", "entity": "meeting", "row_id": "e1000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-19T08:00:00Z", "source": "owner",
        "fields": {"plan_date": "2026-12-19", "starts_at": "14:00", "ends_at": "15:00", "source": "anything"}}
     ]'::jsonb) $$,
  'two meetings are created'
);

select results_eq(
  $$ select title, source, starts_at::text from public.meetings order by starts_at $$,
  $$ values ('Standup', 'screenshot', '10:00:00'), ('', 'owner', '14:00:00') $$,
  'titles are trimmed; an unknown source is the owner''s'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000006", "entity": "meeting", "row_id": "e1000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-19T08:00:00Z", "source": "owner", "fields": {"title": "no times"}}
     ]'::jsonb) $$,
  '22023',
  'a new meeting needs plan_date, starts_at and ends_at',
  'a meeting needs its date and times'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000007", "entity": "meeting", "row_id": "e1000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-19T09:00:00Z", "source": "owner", "fields": {"deleted_at": "2026-12-19T09:00:00Z"}}
     ]'::jsonb) $$,
  'a meeting is soft-deleted'
);

-- Day plans: order is a uuid set, pins keep only uuid → "HH:MM".
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000008", "entity": "day_plan", "row_id": "f1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-19T08:00:00Z", "source": "owner",
        "fields": {"plan_date": "2026-12-19",
                   "task_order": ["d1000000-0000-4000-8000-000000000002", "d1000000-0000-4000-8000-000000000001", "d1000000-0000-4000-8000-000000000002"],
                   "pins": {"d1000000-0000-4000-8000-000000000001": "15:00", "d1000000-0000-4000-8000-000000000002": "25:00", "not-a-uuid": "09:00"},
                   "approved_at": "2026-12-19T08:00:00Z"}}
     ]'::jsonb) $$,
  'a day plan is created'
);

select results_eq(
  $$ select task_order::text[], pins, approved_at is not null from public.day_plans $$,
  $$ values (array['d1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001'],
             '{"d1000000-0000-4000-8000-000000000001": "15:00"}'::jsonb, true) $$,
  'duplicates leave the order; bad pins are dropped'
);

select throws_ok(
  $$ insert into public.day_plans (id, plan_date) values ('f1000000-0000-4000-8000-000000000002', '2026-12-19') $$,
  '23505',
  null,
  'one plan per owner per day'
);

-- The other owner sees none of it.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is(
  (select count(*)::int from public.meetings) + (select count(*)::int from public.day_plans)
    + (select count(*)::int from public.owner_settings),
  0,
  'another owner sees no meetings, plans or settings'
);

select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000009", "entity": "meeting", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-19T10:00:00Z", "source": "owner", "fields": {"title": "hijack"}}
     ]'::jsonb) $$,
  '22023',
  'a new meeting needs plan_date, starts_at and ends_at',
  'another owner''s meeting is invisible: an edit to it is a refused new meeting'
);

select * from finish();
rollback;
