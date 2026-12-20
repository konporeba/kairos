-- S-12 phase 2: meeting notes (migration 20261229100000). The owner reads but cannot write
-- notes or their status; import_meeting_tasks creates each meeting's tasks once, sets
-- waiting-for for items others owe (follow-up: +3 days, or the due date when sooner), logs
-- every task and adds keep / waiting-for suggestions; fail_meeting_note retries and creates the
-- fallback task at the third failure only; claims skip notes not yet due for a retry.
begin;
create extension if not exists pgtap with schema extensions;
select plan(34);

insert into auth.users (id, aud, role, email) values
  ('1c000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'mn-owner@example.com'),
  ('1c000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'mn-other@example.com');

create temporary table d as select sync.owner_today('1c000000-0000-4000-8000-000000000001') as today;
grant select on d to authenticated, service_role;

insert into public.meeting_notes (id, owner_id, origin, wispr_meeting_id, title, started_at, ended_at, summary) values
  ('2c000000-0000-4000-8000-000000000001', '1c000000-0000-4000-8000-000000000001', 'wispr', 'w-1', 'Weekly sync',
   '2026-12-18T09:00:00Z', '2026-12-18T09:45:00Z', '### Next Steps\n- I''ll send the agenda'),
  ('2c000000-0000-4000-8000-000000000002', '1c000000-0000-4000-8000-000000000001', 'wispr', 'w-2', 'Supplier call',
   '2026-12-18T14:00:00Z', '2026-12-18T14:30:00Z', 'summary'),
  ('2c000000-0000-4000-8000-000000000003', '1c000000-0000-4000-8000-000000000002', 'paste', null, 'Not mine',
   '2026-12-18T14:00:00Z', null, 'other owner');

-- --- Shape and grants --------------------------------------------------------------------------

select throws_ok(
  $$ insert into public.meeting_notes (owner_id, origin, wispr_meeting_id, title, started_at)
     values ('1c000000-0000-4000-8000-000000000001', 'wispr', 'w-1', 'Again', now()) $$,
  '23505', null, 'a Wispr meeting is ledgered once per owner');
select throws_ok(
  $$ insert into public.meeting_notes (owner_id, origin, title, started_at)
     values ('1c000000-0000-4000-8000-000000000001', 'wispr', 'No id', now()) $$,
  '23514', null, 'a Wispr note needs its meeting id');
select throws_ok(
  $$ insert into public.meeting_notes (owner_id, origin, title, started_at, summary)
     values ('1c000000-0000-4000-8000-000000000001', 'paste', 'Huge', now(), repeat('x', 204801)) $$,
  '23514', null, 'notes over 200 kB are refused');

select ok(not has_table_privilege('authenticated', 'public.meeting_notes', 'INSERT')
          and not has_table_privilege('authenticated', 'public.meeting_notes', 'DELETE')
          and not has_column_privilege('authenticated', 'public.meeting_notes', 'status', 'UPDATE')
          and not has_column_privilege('authenticated', 'public.meeting_notes', 'attempts', 'UPDATE'),
          'the owner cannot write meeting notes or their status columns');
select ok(has_column_privilege('authenticated', 'public.tasks', 'meeting_note_id', 'UPDATE')
          and has_column_privilege('authenticated', 'public.tasks', 'source_quote', 'UPDATE'),
          'the owner may set a task''s meeting and quote');
select ok(not has_function_privilege('authenticated', 'public.import_meeting_tasks(uuid, uuid, jsonb, text)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.fail_meeting_note(uuid, uuid, text)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.claim_meeting_notes(uuid, integer, uuid[])', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.wispr_checked(uuid, timestamptz, text)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.import_meeting_tasks(uuid, uuid, jsonb, text)', 'EXECUTE'),
          'the meeting functions are the service role''s alone');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1c000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is((select count(*)::int from public.meeting_notes), 2, 'the owner sees only their own meeting notes');
select throws_ok(
  $$ update public.meeting_notes set status = 'done' where id = '2c000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'the owner cannot change a note''s status');

-- The owner links a task to their own note through sync; a foreign note id is dropped.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'cc000000-0000-4000-8000-000000000001', 'entity', 'task', 'row_id', 'ec000000-0000-4000-8000-000000000001',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'from meeting', 'raw_input', 'from meeting', 'captured_at', '2026-12-20T09:00:00Z',
                                 'meeting_note_id', '2c000000-0000-4000-8000-000000000001', 'source_quote', '  send the agenda  ')),
  jsonb_build_object('id', 'cc000000-0000-4000-8000-000000000002', 'entity', 'task', 'row_id', 'ec000000-0000-4000-8000-000000000002',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'foreign', 'raw_input', 'foreign', 'captured_at', '2026-12-20T09:00:00Z',
                                 'meeting_note_id', '2c000000-0000-4000-8000-000000000003'))
));
select results_eq(
  $$ select meeting_note_id, source_quote from public.tasks where id = 'ec000000-0000-4000-8000-000000000001' $$,
  $$ values ('2c000000-0000-4000-8000-000000000001'::uuid, 'send the agenda'::text) $$,
  'the owner links a task to their meeting note, with the quote trimmed');
select is((select meeting_note_id from public.tasks where id = 'ec000000-0000-4000-8000-000000000002'), null,
          'another owner''s note is not linked');
-- Clear the owner's own test tasks so the counts below are only imports.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'cc000000-0000-4000-8000-000000000003', 'entity', 'task', 'row_id', 'ec000000-0000-4000-8000-000000000001',
    'edited_at', '2026-12-20T09:01:00Z', 'source', 'owner', 'fields', jsonb_build_object('meeting_note_id', null))
));
select is((select meeting_note_id from public.tasks where id = 'ec000000-0000-4000-8000-000000000001'), null,
          'the owner can unlink a task');

select is(sync.default_follow_up(null, '1c000000-0000-4000-8000-000000000002'), (select today + 3 from d),
          'a signed-in caller gets their own follow-up default');
reset role;

-- --- Import ------------------------------------------------------------------------------------
set local role service_role;

create temporary table items as select jsonb_build_array(
  jsonb_build_object('title', 'Send the agenda', 'quote', 'I''ll send the agenda for the next sync tomorrow.',
                     'owner', 'me', 'person', null, 'due_date', (select today + 1 from d), 'confidence', 0.95),
  jsonb_build_object('title', 'Supplier pricing', 'quote', 'Tom will confirm supplier pricing by Friday.',
                     'owner', 'other', 'person', 'Tom Nowak', 'due_date', (select today + 1 from d), 'confidence', 0.9),
  jsonb_build_object('title', 'Contract terms', 'quote', 'Anna might look into the contract terms.',
                     'owner', 'other', 'person', 'Anna', 'due_date', null, 'confidence', 0.5),
  jsonb_build_object('title', 'Book a room', 'quote', 'We should book a room for the workshop.',
                     'owner', 'unclear', 'person', 'Anna', 'due_date', '2026-02-30', 'confidence', 0.8),
  jsonb_build_object('title', 'Someone', 'quote', 'Someone should check.', 'owner', 'other', 'person', '  ', 'confidence', 0.8),
  jsonb_build_object('title', '   ', 'owner', 'me')
) as v;

select is(public.import_meeting_tasks('1c000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000001',
                                      (select v from items), 'claude-test'), 5,
          'one task per item with a title');
select is(public.import_meeting_tasks('1c000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000001',
                                      (select v from items), 'claude-test'), 0,
          'a second import of the same meeting creates nothing');
select is((select count(*)::int from public.tasks where meeting_note_id = '2c000000-0000-4000-8000-000000000001'), 5,
          'the meeting''s tasks exist once');
select results_eq(
  $$ select status, processed_at is not null from public.meeting_notes where id = '2c000000-0000-4000-8000-000000000001' $$,
  $$ values ('done'::text, true) $$,
  'the note is done');

select results_eq(
  $$ select waiting_for, follow_up_on, due_date, raw_input, source_quote, field_source ->> 'waiting_for'
     from public.tasks where title = 'Supplier pricing' $$,
  $$ select 'Tom Nowak'::text, today + 1, today + 1, 'Tom will confirm supplier pricing by Friday.'::text,
            'Tom will confirm supplier pricing by Friday.'::text, 'ai'::text from d $$,
  'an item another person owes waits on them; a sooner due date is the follow-up');
select is((select follow_up_on from public.tasks where title = 'Contract terms'), (select today + 3 from d),
          'without a due date the follow-up is 3 days ahead');
select results_eq(
  $$ select waiting_for, due_date, ai_sorted_at from public.tasks where title = 'Send the agenda' $$,
  $$ select null::text, today + 1, null::timestamptz from d $$,
  'the owner''s own item is a normal task, left for AI sorting');
select results_eq(
  $$ select waiting_for, due_date from public.tasks where title = 'Book a room' $$,
  $$ values (null::text, null::date) $$,
  'an unclear owner stays the owner''s; an impossible date is dropped');
select is((select waiting_for from public.tasks where title = 'Someone'), null,
          'an "other" item without a person is treated as unclear');

select is((select count(*)::int from public.ai_changes where batch_id = '2c000000-0000-4000-8000-000000000001'
             and field = 'created' and kind = 'applied'), 5,
          'every task is logged as created');
select is((select after from public.ai_changes a join public.tasks t on t.id = a.row_id
           where t.title = 'Supplier pricing' and a.field = 'created'),
          (select jsonb_build_object('title', 'Supplier pricing', 'due_date', today + 1, 'waiting_for', 'Tom Nowak') from d),
          'the log holds the title, due date and person');
select results_eq(
  $$ select t.title from public.ai_changes a join public.tasks t on t.id = a.row_id
     where a.batch_id = '2c000000-0000-4000-8000-000000000001' and a.field = 'keep' and a.kind = 'suggested' $$,
  $$ values ('Contract terms'::text) $$,
  'only an item under 0.67 asks to be kept');
select results_eq(
  $$ select t.title, a.after from public.ai_changes a join public.tasks t on t.id = a.row_id
     where a.batch_id = '2c000000-0000-4000-8000-000000000001' and a.field = 'waiting_for' order by t.title $$,
  $$ values ('Book a room'::text, '"Anna"'::jsonb), ('Someone'::text, 'null'::jsonb) $$,
  'unclear items suggest the first person named, or none');

-- --- Failures and the fallback -----------------------------------------------------------------

select is(public.fail_meeting_note('1c000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000002', 'boom 1'), false,
          'a first failure creates no task');
select is((select count(*)::int from public.claim_meeting_notes('1c000000-0000-4000-8000-000000000001', 5)), 0,
          'a failed note is not claimed again before its retry time');
reset role;
update public.meeting_notes set next_attempt_at = now() - interval '1 second' where id = '2c000000-0000-4000-8000-000000000002';
set local role service_role;
select is((select count(*)::int from public.claim_meeting_notes('1c000000-0000-4000-8000-000000000001', 5)), 1,
          'once its retry time has come it is claimed (done notes never are)');
select is(public.fail_meeting_note('1c000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000002', 'boom 2'), false,
          'a second failure creates no task');
select is(public.fail_meeting_note('1c000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000002', 'boom 3'), true,
          'the third failure creates the fallback task');
select results_eq(
  $$ select t.title, t.due_date, n.status, n.attempts
     from public.tasks t join public.meeting_notes n on n.id = t.meeting_note_id
     where n.id = '2c000000-0000-4000-8000-000000000002' $$,
  $$ select 'Go through action items: Supplier call (18 Dec)'::text, today, 'failed'::text, 3 from d $$,
  'the fallback is due today, linked to the note, and the note is failed');
select is(public.fail_meeting_note('1c000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000002', 'boom 4'), false,
          'a given-up note creates no second fallback');


-- --- The schedule ---------------------------------------------------------------------------------
reset role;
select is((select schedule from cron.job where jobname = 'meeting-notes'), '*/10 * * * *', 'the sweep runs every 10 minutes');
delete from vault.secrets where name = 'kairos_meeting_notes_url';
select jobs.meeting_notes_sweep();
select is((select status from public.job_runs where job_name = 'meeting-notes' and owner_id = '1c000000-0000-4000-8000-000000000001'),
          'failed', 'without its Vault secrets the job records a failed run');

select * from finish();
rollback;
