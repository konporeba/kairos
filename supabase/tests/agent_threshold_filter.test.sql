-- S-18 review fix (migration 20270115090000): changes an AI tool made are not the app's AI, so
-- the owner undoing them does not raise the confidence bars. The in-app chat (S-17) writes as the
-- AI tool kairos-chat, so the same holds for it.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

insert into auth.users (id, aud, role, email) values
  ('1c000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'thr-owner@example.com');
insert into public.tasks (id, owner_id, title, raw_input, captured_at) values
  ('e1c00000-0000-4000-8000-000000000001', '1c000000-0000-4000-8000-000000000001', 't', 't', now() - interval '1 day');

-- Three undone list changes, all from an AI tool.
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, kind, status, model, client_id, client_name, created_at)
select '1c000000-0000-4000-8000-000000000001', 'e1c00000-0000-4000-8000-000000000001', 'list_id', 'null', 'null', null, 'applied', 'undone',
       'agent', 'client-1', 'Claude Code', now() - make_interval(mins => g)
from generate_series(1, 3) g;
select is((select count(*)::int from public.adjust_ai_thresholds('1c000000-0000-4000-8000-000000000001')), 0,
  'undoing a tool''s changes does not move the bar');

-- S-17: the same from the in-app chat (client kairos-chat) don't either.
update public.ai_changes set client_id = 'kairos-chat', client_name = 'Kairos chat'
where owner_id = '1c000000-0000-4000-8000-000000000001';
select is((select count(*)::int from public.adjust_ai_thresholds('1c000000-0000-4000-8000-000000000001')), 0,
  'undoing the chat''s changes does not move the bar');

-- The same three from the app's AI do.
update public.ai_changes set model = null, client_id = null, client_name = null, confidence = 0.95
where owner_id = '1c000000-0000-4000-8000-000000000001';
select is((select count(*)::int from public.adjust_ai_thresholds('1c000000-0000-4000-8000-000000000001')), 1,
  'the app''s own AI changes still count');

select * from finish();
rollback;
