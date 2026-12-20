-- S-10 phase 2: reminders on tasks (migration 20261225100000). Cleaned, never refused; the
-- owner's alone; gone when the due date is; turned into moments the same way as the device
-- (parity cases from src/lib/__tests__/reminders.test.ts). The time zone setting is validated.
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into auth.users (id, aud, role, email) values
  ('19000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rm-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"19000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- Cleaning: valid shapes, each once, at most 3, in order.
select is(
  sync.reminders('[{"minutes": 15}, {"minutes": 7}, {"days": 1, "at": "18:00"}, {"minutes": 15},
                   {"days": 8, "at": "09:00"}, {"days": 0, "at": "24:00"}, "x", {"days": 2, "at": "09:00"}, {"minutes": 0}]'),
  '[{"minutes": 15}, {"days": 1, "at": "18:00"}, {"days": 2, "at": "09:00"}]'::jsonb,
  'sync.reminders keeps valid shapes once, at most 3');
select is(sync.reminders('"nope"'), '[]'::jsonb, 'a non-array is empty');

select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-10T09:00:00Z", "source": "owner",
   "fields": {"title": "dentist", "raw_input": "dentist", "captured_at": "2027-01-10T09:00:00Z",
              "due_date": "2027-01-15", "due_time": "14:00", "reminders": [{"minutes": 15}, {"minutes": 99}]}},
  {"id": "ca000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000002",
   "edited_at": "2027-01-10T09:00:00Z", "source": "owner",
   "fields": {"title": "someday", "raw_input": "someday", "captured_at": "2027-01-10T09:00:00Z", "reminders": [{"minutes": 0}]}}
]'::jsonb);
select results_eq(
  $$ select reminders from public.tasks order by id $$,
  $$ values ('[{"minutes": 15}]'::jsonb), ('[]'::jsonb) $$,
  'a new task keeps its clean reminders; one without a due date has none');
select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000008", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000002",
   "edited_at": "2027-01-10T09:10:00Z", "source": "owner", "fields": {"reminders": [{"minutes": 0}]}}
]'::jsonb);
select is((select reminders from public.tasks where id = 'ea000000-0000-4000-8000-000000000002'), '[]'::jsonb,
  'adding reminders to a task with no due date keeps none');

select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-10T10:00:00Z", "source": "owner", "fields": {"reminders": [{"minutes": 0}, {"days": 1, "at": "18:00"}]}}
]'::jsonb);
select results_eq(
  $$ select reminders, field_source ->> 'reminders' from public.tasks where id = 'ea000000-0000-4000-8000-000000000001' $$,
  $$ values ('[{"minutes": 0}, {"days": 1, "at": "18:00"}]'::jsonb, 'owner') $$,
  'an owner change sets them');

select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-10T09:30:00Z", "source": "owner", "fields": {"reminders": []}}
]'::jsonb);
select is((select jsonb_array_length(reminders) from public.tasks where id = 'ea000000-0000-4000-8000-000000000001'), 2, 'an older change loses');

select throws_ok(
  $$ select public.apply_changes('[{"id": "ca000000-0000-4000-8000-000000000005", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-10T11:00:00Z", "source": "ai", "fields": {"reminders": []}}]'::jsonb) $$,
  '22023', null, 'the AI may not set reminders');

-- Moving the due date keeps them; clearing it removes them.
select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000006", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-10T12:00:00Z", "source": "owner", "fields": {"due_date": "2027-01-16"}}
]'::jsonb);
select is((select jsonb_array_length(reminders) from public.tasks where id = 'ea000000-0000-4000-8000-000000000001'), 2, 'moving the due date keeps them');
select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000007", "entity": "task", "row_id": "ea000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-10T13:00:00Z", "source": "owner", "fields": {"due_date": null}}
]'::jsonb);
select is((select reminders from public.tasks where id = 'ea000000-0000-4000-8000-000000000001'), '[]'::jsonb, 'clearing the due date clears them');

-- Parity with the device (src/lib/__tests__/reminders.test.ts).
select results_eq(
  $$ select m from sync.reminder_moments('2027-01-15', '14:00', '[{"minutes": 15}, {"minutes": 0}, {"minutes": 1440}]', 'Europe/Warsaw') m $$,
  $$ values ('2027-01-14T13:00:00Z'::timestamptz), ('2027-01-15T12:45:00Z'), ('2027-01-15T13:00:00Z') $$,
  'parity: a timed task in winter');
select results_eq(
  $$ select m from sync.reminder_moments('2027-07-01', null, '[{"days": 0, "at": "09:00"}, {"days": 1, "at": "18:00"}]', 'Europe/Warsaw') m $$,
  $$ values ('2027-06-30T16:00:00Z'::timestamptz), ('2027-07-01T07:00:00Z') $$,
  'parity: summer time and days before');
select results_eq(
  $$ select m from sync.reminder_moments('2027-01-15', null, '[{"minutes": 30}]', 'Europe/Warsaw') m $$,
  $$ values ('2027-01-15T08:00:00Z'::timestamptz) $$,
  'parity: minutes on a task with no time = 09:00');
select results_eq(
  $$ select m from sync.reminder_moments('2027-03-28', '10:00', '[{"minutes": 0}, {"minutes": 1440}]', 'Europe/Warsaw') m $$,
  $$ values ('2027-03-27T08:00:00Z'::timestamptz), ('2027-03-28T08:00:00Z') $$,
  'parity: across the spring change');
select results_eq(
  $$ select m from sync.reminder_moments('2027-10-31', '09:00', '[{"minutes": 0}, {"days": 1, "at": "09:00"}]', 'Europe/Warsaw') m $$,
  $$ values ('2027-10-30T07:00:00Z'::timestamptz), ('2027-10-31T08:00:00Z') $$,
  'parity: across the autumn change');
select results_eq(
  $$ select m from sync.reminder_moments('2027-03-28', null, '[{"days": 0, "at": "02:30"}]', 'Europe/Warsaw') m $$,
  $$ values ('2027-03-28T01:30:00Z'::timestamptz) $$,
  'parity: a skipped local time counts with the winter offset');

-- The time zone setting.
select public.apply_changes('[
  {"id": "ca000000-0000-4000-8000-000000000010", "entity": "setting", "row_id": "19000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-10T09:00:00Z", "source": "owner", "fields": {"time_zone": "Europe/London"}}
]'::jsonb);
select is((select time_zone from public.owner_settings), 'Europe/London', 'the owner sets the time zone');
select throws_ok(
  $$ select public.apply_changes('[{"id": "ca000000-0000-4000-8000-000000000011", "entity": "setting", "row_id": "19000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-10T10:00:00Z", "source": "owner", "fields": {"time_zone": "Mars/Base"}}]'::jsonb) $$,
  '22023', null, 'an unknown time zone is refused');

select * from finish();
rollback;
