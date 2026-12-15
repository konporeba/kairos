-- S-02 phase 5: parent_id and checklist on tasks, merged like other task fields; a self-parent
-- and a non-array checklist are normalised, never refused.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email)
values ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- A subtask may arrive before its parent (same batch, parent second).
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "d2000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
        "fields": {"title": "book venue", "raw_input": "book venue", "captured_at": "2026-12-15T10:00:00Z",
                   "parent_id": "d1000000-0000-4000-8000-000000000001"}},
       {"id": "c5000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
        "fields": {"title": "plan offsite", "raw_input": "plan offsite", "captured_at": "2026-12-15T10:00:00Z",
                   "checklist": [{"id": "i1", "text": "budget", "done": false}, {"id": "i2", "text": "dates", "done": true}]}}
     ]'::jsonb) $$,
  'a subtask and its parent with a checklist are saved in one batch'
);

select results_eq(
  $$ select s.parent_id::text, jsonb_array_length(p.checklist), p.checklist -> 1 ->> 'text'
     from public.tasks s, public.tasks p
     where s.id = 'd2000000-0000-4000-8000-000000000002' and p.id = 'd1000000-0000-4000-8000-000000000001' $$,
  $$ values ('d1000000-0000-4000-8000-000000000001', 2, 'dates') $$,
  'the subtask points at its parent; the checklist is stored as sent'
);

select is(
  (select field_edited_at ? 'checklist' and field_source ->> 'checklist' = 'owner'
   from public.tasks where id = 'd1000000-0000-4000-8000-000000000001'),
  true,
  'the checklist records its edit time and source'
);

-- The checklist is one field: a later edit replaces it, an older one is ignored.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T11:00:00Z", "source": "owner",
        "fields": {"checklist": [{"id": "i1", "text": "budget", "done": true}]}},
       {"id": "c5000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T10:30:00Z", "source": "owner", "fields": {"checklist": []}}
     ]'::jsonb) $$,
  'a later and an older checklist run'
);

select is(
  (select checklist from public.tasks where id = 'd1000000-0000-4000-8000-000000000001'),
  '[{"id": "i1", "text": "budget", "done": true}]'::jsonb,
  'the later checklist wins whole'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000005", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T12:00:00Z", "source": "owner",
        "fields": {"checklist": "not a list", "parent_id": "d1000000-0000-4000-8000-000000000001"}}
     ]'::jsonb) $$,
  'a non-array checklist and a self-parent are not refused'
);

select results_eq(
  $$ select checklist, parent_id from public.tasks where id = 'd1000000-0000-4000-8000-000000000001' $$,
  $$ values ('[]'::jsonb, null::uuid) $$,
  'they become an empty checklist and no parent'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c5000000-0000-4000-8000-000000000006", "entity": "task", "row_id": "d3000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-15T12:00:00Z", "source": "owner",
        "fields": {"title": "loop", "raw_input": "loop", "captured_at": "2026-12-15T12:00:00Z",
                   "parent_id": "d3000000-0000-4000-8000-000000000003", "checklist": null}}
     ]'::jsonb) $$,
  'a new task naming itself as parent is not refused'
);

select results_eq(
  $$ select checklist, parent_id from public.tasks where id = 'd3000000-0000-4000-8000-000000000003' $$,
  $$ values ('[]'::jsonb, null::uuid) $$,
  'a new self-parented task is top-level with an empty checklist'
);

-- The AI never overwrites what the owner set: here, the subtask's parent.
select lives_ok(
  $$ select public.apply_changes('[{"id": "c5000000-0000-4000-8000-000000000007", "entity": "task",
       "row_id": "d2000000-0000-4000-8000-000000000002", "edited_at": "2026-12-15T13:00:00Z", "source": "ai",
       "fields": {"parent_id": null}}]'::jsonb) $$,
  'an ai change to the parent runs'
);

select is(
  (select parent_id::text from public.tasks where id = 'd2000000-0000-4000-8000-000000000002'),
  'd1000000-0000-4000-8000-000000000001',
  'but the owner''s parent stays'
);

select * from finish();
rollback;
