-- S-15 review F8 (migration 20270117130000): notes are the owner's alone. The app's AI may not set
-- them, on an existing task or a new one; the owner still can.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

insert into auth.users (id, aud, role, email) values
  ('15800000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'notes-only-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15800000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select public.apply_changes('[{"entity": "task", "row_id": "e1580000-0000-4000-8000-000000000001", "edited_at": "2027-01-17T09:00:00Z",
  "source": "owner", "fields": {"title": "Call the bank", "raw_input": "Call the bank", "captured_at": "2027-01-17T09:00:00Z", "notes": "Ask about the fee"}}]'::jsonb);
select is((select notes from public.tasks where id = 'e1580000-0000-4000-8000-000000000001'), 'Ask about the fee', 'the owner sets notes');

select throws_ok(
  $$ select public.apply_changes('[{"entity": "task", "row_id": "e1580000-0000-4000-8000-000000000001", "edited_at": "2027-01-17T09:05:00Z",
       "source": "ai", "fields": {"notes": "Rewritten by the AI"}}]'::jsonb) $$,
  '22023', 'the AI may not set notes', 'the AI may not change notes');
select throws_ok(
  $$ select public.apply_changes('[{"entity": "task", "row_id": "e1580000-0000-4000-8000-000000000002", "edited_at": "2027-01-17T09:05:00Z",
       "source": "ai", "fields": {"title": "New", "raw_input": "New", "captured_at": "2027-01-17T09:05:00Z", "notes": "x"}}]'::jsonb) $$,
  '22023', 'the AI may not set notes', 'the AI may not create a task with notes');
select is((select notes from public.tasks where id = 'e1580000-0000-4000-8000-000000000001'), 'Ask about the fee', 'the notes are unchanged');

select * from finish();
rollback;
