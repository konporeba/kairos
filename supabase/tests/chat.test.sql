-- S-17 phase 1: chat data (migration 20270116090000_chat.sql). The owner reads only their own
-- chat messages and cannot write them; chat_begin_message is the server's alone, checks the task,
-- counts messages per local day (the 101st is refused and not counted) and deletes week-old
-- messages; a conversation keeps its 50 newest messages; chat_clear empties only the requested
-- conversation; hard-deleting a task removes its conversation. RLS and the "no tool tokens"
-- policy on both tables are checked by rls_guard and tool_token_guard.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

insert into auth.users (id, aud, role, email) values
  ('17000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ch-owner@example.com'),
  ('17000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ch-other@example.com');

insert into public.tasks (id, owner_id, title, raw_input, captured_at, deleted_at, field_edited_at, field_source) values
  ('e1700000-0000-4000-8000-000000000001', '17000000-0000-4000-8000-000000000001', 'Book dentist', 'Book dentist', now(), null, '{}', '{}'),
  ('e1700000-0000-4000-8000-000000000002', '17000000-0000-4000-8000-000000000001', 'Gone', 'Gone', now(), now(), '{}', '{}'),
  ('e1700000-0000-4000-8000-000000000003', '17000000-0000-4000-8000-000000000001', 'Gym', 'Gym', now(), null, '{}', '{}'),
  ('e1700000-0000-4000-8000-000000000021', '17000000-0000-4000-8000-000000000002', 'Other owner', 'Other owner', now(), null, '{}', '{}');

insert into public.chat_messages (owner_id, task_id, role, body) values
  ('17000000-0000-4000-8000-000000000001', null, 'owner', 'what is due this week?'),
  ('17000000-0000-4000-8000-000000000001', null, 'assistant', 'Two tasks.'),
  ('17000000-0000-4000-8000-000000000001', 'e1700000-0000-4000-8000-000000000001', 'owner', 'which is closest?'),
  ('17000000-0000-4000-8000-000000000002', null, 'owner', 'someone else');

-- --- Privileges --------------------------------------------------------------------------------

select ok(not has_function_privilege('anon', 'public.chat_begin_message(uuid, uuid)', 'execute'), 'anonymous callers cannot begin a chat message');
select ok(not has_function_privilege('authenticated', 'public.chat_begin_message(uuid, uuid)', 'execute'), 'the owner cannot call the server''s chat_begin_message');
select ok(has_function_privilege('service_role', 'public.chat_begin_message(uuid, uuid)', 'execute'), 'the service can begin a chat message');
select ok(has_function_privilege('authenticated', 'public.chat_clear(uuid)', 'execute')
          and not has_function_privilege('anon', 'public.chat_clear(uuid)', 'execute'), 'the owner, not anonymous callers, can clear a chat');

-- --- The owner's reads -------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"17000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select is((select count(*)::int from public.chat_messages), 3, 'the owner reads only their own chat messages');
select throws_ok(
  $$ insert into public.chat_messages (task_id, role, body) values (null, 'owner', 'sneaky') $$,
  '42501', null, 'the owner cannot insert a chat message directly');
select throws_ok(
  $$ update public.chat_messages set body = 'edited' $$,
  '42501', null, 'the owner cannot edit a chat message');
select throws_ok(
  $$ insert into public.chat_usage (owner_id, day, messages) values ('17000000-0000-4000-8000-000000000001', current_date, 0) $$,
  '42501', null, 'the owner cannot reset the chat counter');
reset role;

-- --- chat_begin_message ------------------------------------------------------------------------

set local role service_role;
select throws_ok(
  $$ select public.chat_begin_message('17000000-0000-4000-8000-000000000001', 'e1700000-0000-4000-8000-000000000021') $$,
  'P0002', 'no such task', 'another owner''s task is refused');
select throws_ok(
  $$ select public.chat_begin_message('17000000-0000-4000-8000-000000000001', 'e1700000-0000-4000-8000-000000000002') $$,
  'P0002', 'no such task', 'a deleted task is refused');
select lives_ok(
  $$ do $d$ begin
       for i in 1..100 loop
         perform public.chat_begin_message('17000000-0000-4000-8000-000000000001', case when i % 2 = 0 then 'e1700000-0000-4000-8000-000000000001'::uuid end);
       end loop;
     end $d$ $$,
  '100 messages a day are allowed, across conversations');
reset role;
select is(
  (select messages from public.chat_usage where owner_id = '17000000-0000-4000-8000-000000000001' and day = sync.owner_today('17000000-0000-4000-8000-000000000001')),
  100, 'each message is counted on the owner''s local day');
set local role service_role;
select throws_ok(
  $$ select public.chat_begin_message('17000000-0000-4000-8000-000000000001', null) $$,
  '54000', 'Today''s 100 chat messages are used up. Chat again tomorrow.', 'the 101st message is refused');
reset role;
select is(
  (select messages from public.chat_usage where owner_id = '17000000-0000-4000-8000-000000000001' and day = sync.owner_today('17000000-0000-4000-8000-000000000001')),
  100, 'a refused message is not counted');
set local role service_role;
select lives_ok(
  $$ select public.chat_begin_message('17000000-0000-4000-8000-000000000002', null) $$,
  'another owner has their own count');
reset role;

-- Week-old counters and messages go.
insert into public.chat_usage (owner_id, day, messages) values
  ('17000000-0000-4000-8000-000000000002', sync.owner_today('17000000-0000-4000-8000-000000000002') - 9, 40);
insert into public.chat_messages (owner_id, task_id, role, body, created_at) values
  ('17000000-0000-4000-8000-000000000002', null, 'owner', 'eight days old', now() - interval '8 days'),
  ('17000000-0000-4000-8000-000000000002', null, 'owner', 'six days old', now() - interval '6 days'),
  ('17000000-0000-4000-8000-000000000001', null, 'owner', 'the owner''s old one', now() - interval '8 days');
set local role service_role;
select public.chat_begin_message('17000000-0000-4000-8000-000000000002', null);
reset role;
select results_eq(
  $$ select body from public.chat_messages where owner_id = '17000000-0000-4000-8000-000000000002' order by created_at $$,
  $$ values ('six days old'), ('someone else') $$,
  'messages older than 7 days are deleted, newer ones kept');
select is((select count(*)::int from public.chat_messages where body = 'the owner''s old one'), 1, 'only the calling owner''s messages are pruned');
select is((select count(*)::int from public.chat_usage where owner_id = '17000000-0000-4000-8000-000000000002'), 1, 'counters older than a week are deleted');

-- --- 50 per conversation -----------------------------------------------------------------------

insert into public.chat_messages (owner_id, task_id, role, body, created_at)
select '17000000-0000-4000-8000-000000000001', 'e1700000-0000-4000-8000-000000000003', 'owner', 'gym ' || i, now() - interval '1 hour' + i * interval '1 second'
from generate_series(1, 55) i;
select is((select count(*)::int from public.chat_messages where task_id = 'e1700000-0000-4000-8000-000000000003'), 50, 'a conversation keeps at most 50 messages');
select is((select min(body) filter (where body in ('gym 1', 'gym 5', 'gym 6')) from public.chat_messages where task_id = 'e1700000-0000-4000-8000-000000000003'),
  'gym 6', 'the oldest messages go first');
select is((select count(*)::int from public.chat_messages where owner_id = '17000000-0000-4000-8000-000000000001' and task_id is null), 3,
  'other conversations are untouched');

-- --- chat_clear --------------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"17000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select public.chat_clear(null);
select results_eq(
  $$ select coalesce(task_id::text, 'general'), count(*)::int from public.chat_messages group by task_id order by 1 $$,
  $$ values ('e1700000-0000-4000-8000-000000000001', 1), ('e1700000-0000-4000-8000-000000000003', 50) $$,
  'New chat empties only the general chat');
reset role;
select is((select count(*)::int from public.chat_messages where owner_id = '17000000-0000-4000-8000-000000000002'), 2,
  'another owner''s general chat is untouched');

-- --- A task's hard delete ----------------------------------------------------------------------

delete from public.tasks where id = 'e1700000-0000-4000-8000-000000000003';
select is((select count(*)::int from public.chat_messages where task_id = 'e1700000-0000-4000-8000-000000000003'), 0,
  'hard-deleting a task removes its conversation');

select * from finish();
rollback;
