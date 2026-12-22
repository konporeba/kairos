-- S-27 phases 1 and 4: the weekly review (migrations 20270109090000–20270109140000). The review day and
-- time sync as settings; weekly_reviews rows sync with first-write-wins opened/finished, on a
-- shared id; sync.week_review_figures agrees with report_summary and orders wins and slipped
-- tasks by the stated rules; the weekly-summary job makes one summary and at most one push per
-- week. now() cannot be pinned, so rows are placed relative to the current Warsaw week: L is the
-- Monday of last week.
begin;
create extension if not exists pgtap with schema extensions;
select plan(40);

insert into auth.users (id, aud, role, email) values
  ('27000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wr-owner@example.com'),
  ('27000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'wr-other@example.com'),
  ('27000000-0000-4000-8000-000000000011', 'authenticated', 'authenticated', 'wr-due@example.com'),
  ('27000000-0000-4000-8000-000000000012', 'authenticated', 'authenticated', 'wr-finished@example.com'),
  ('27000000-0000-4000-8000-000000000013', 'authenticated', 'authenticated', 'wr-late@example.com');

create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Europe/Warsaw')::date $$;
create function pg_temp.l() returns date language sql as $$ select date_trunc('week', pg_temp.today()::timestamp)::date - 7 $$;
create function pg_temp.at(day date, hm text) returns timestamptz language sql as $$
  select (day + hm::time) at time zone 'Europe/Warsaw'
$$;
create function pg_temp.task(
  id text, title text, completed timestamptz default null, important boolean default null, urgent boolean default null,
  due date default null, project text default null, deleted timestamptz default null,
  waiting text default null, follow_up date default null
) returns void language sql as $$
  insert into public.tasks (id, owner_id, title, raw_input, captured_at, completed_at, important, urgent, due_date, project_id,
                            deleted_at, waiting_for, follow_up_on)
  values (id::uuid, '27000000-0000-4000-8000-000000000001', title, title, now() - interval '90 days', completed, important, urgent,
          due, project::uuid, deleted, waiting, follow_up)
$$;
create function pg_temp.post(task text, days int, created timestamptz) returns void language sql as $$
  insert into public.postponements (owner_id, task_id, from_date, to_date, kind, created_at)
  values ('27000000-0000-4000-8000-000000000001', task::uuid, '2026-01-01'::date, '2026-01-01'::date + days, 'auto', created)
$$;
create function pg_temp.day(d date, outcome text, approved boolean, planned int, done int) returns void language sql as $$
  insert into public.plan_days (owner_id, day, outcome, approved, planned, done, q1_planned, q1_done, streak, freezes, hits_toward_freeze)
  values ('27000000-0000-4000-8000-000000000001', d, outcome, approved, planned, done, 0, 0, 0, 0, 0)
$$;
create function pg_temp.figures() returns jsonb language sql as $$ select public.weekly_review(pg_temp.l()) $$;

-- --- Fixtures (last week, L … L+6) -------------------------------------------------------------

insert into public.projects (id, owner_id, name, started_at, completed_at) values
  ('c2700000-0000-4000-8000-000000000001', '27000000-0000-4000-8000-000000000001', 'Move', now() - interval '90 days', null),
  ('c2700000-0000-4000-8000-000000000002', '27000000-0000-4000-8000-000000000001', 'Website', now() - interval '90 days', pg_temp.at(pg_temp.l() + 3, '15:00'));

-- Wins. Q1: important and due the day it was done. Q2: marked important; important through an
-- active project; and "Due later", due 5 days after it was done (urgent today, not then).
select pg_temp.task('a2700000-0000-4000-8000-000000000001', 'Q1 win', pg_temp.at(pg_temp.l() + 2, '12:00'), true, null, pg_temp.l() + 2);
select pg_temp.task('a2700000-0000-4000-8000-000000000002', 'Q2 win', pg_temp.at(pg_temp.l() + 1, '12:00'), true);
select pg_temp.task('a2700000-0000-4000-8000-000000000003', 'Q2 project', pg_temp.at(pg_temp.l() + 1, '10:00'), null, null, null, 'c2700000-0000-4000-8000-000000000001');
select pg_temp.task('a2700000-0000-4000-8000-000000000004', 'Due later', pg_temp.at(pg_temp.l(), '12:00'), true, null, pg_temp.l() + 5);
-- A promise kept (any quadrant), then the rest; equal completion times by title.
select pg_temp.task('a2700000-0000-4000-8000-000000000005', 'Promised', pg_temp.at(pg_temp.l() + 3, '12:00'), false);
insert into public.ready_by_shares (id, owner_id, task_id, early_on, late_on, confidence, shared_at)
values (gen_random_uuid(), '27000000-0000-4000-8000-000000000001', 'a2700000-0000-4000-8000-000000000005', pg_temp.l() + 4, pg_temp.l() + 4, 'high', now() - interval '20 days');
select pg_temp.task('a2700000-0000-4000-8000-000000000006', 'Zeta', pg_temp.at(pg_temp.l() + 4, '12:00'), false);
select pg_temp.task('a2700000-0000-4000-8000-000000000007', 'Alpha', pg_temp.at(pg_temp.l() + 4, '12:00'), false);
-- Done, then deleted: counted as done, not shown as a win.
select pg_temp.task('a2700000-0000-4000-8000-000000000008', 'Deleted win', pg_temp.at(pg_temp.l() + 2, '09:00'), true, null, null, null, now());

-- Slipped. A: postponed twice last week. B: chronic, but not postponed last week. C: undated,
-- never postponed. D: postponed, then done. G, E, F: once each; G slipped more days; E and F tie
-- and go by title.
select pg_temp.task('a2700000-0000-4000-8000-00000000000a', 'A slipped');
select pg_temp.task('a2700000-0000-4000-8000-00000000000b', 'B chronic');
select pg_temp.task('a2700000-0000-4000-8000-00000000000c', 'C missed');
select pg_temp.task('a2700000-0000-4000-8000-00000000000d', 'D done', pg_temp.at(pg_temp.l() + 5, '12:00'), false);
select pg_temp.task('a2700000-0000-4000-8000-00000000000e', 'E tie');
select pg_temp.task('a2700000-0000-4000-8000-00000000000f', 'F tie');
select pg_temp.task('a2700000-0000-4000-8000-000000000010', 'G slipped far');
select pg_temp.post('a2700000-0000-4000-8000-00000000000a', 1, pg_temp.at(pg_temp.l() + 1, '00:05'));
select pg_temp.post('a2700000-0000-4000-8000-00000000000a', 1, pg_temp.at(pg_temp.l() + 2, '00:05'));
select pg_temp.post('a2700000-0000-4000-8000-00000000000b', 1, pg_temp.at(pg_temp.l() - 14 + i, '00:05')) from generate_series(0, 4) i;
select pg_temp.post('a2700000-0000-4000-8000-00000000000d', 1, pg_temp.at(pg_temp.l() + 3, '00:05'));
select pg_temp.post('a2700000-0000-4000-8000-00000000000e', 3, pg_temp.at(pg_temp.l() + 3, '00:05'));
select pg_temp.post('a2700000-0000-4000-8000-00000000000f', 3, pg_temp.at(pg_temp.l() + 3, '00:05'));
select pg_temp.post('a2700000-0000-4000-8000-000000000010', 5, pg_temp.at(pg_temp.l() + 4, '00:05'));

-- Follow-ups: one late, one due today (not late).
select pg_temp.task('a2700000-0000-4000-8000-000000000020', 'Ask Anna', null, null, null, null, null, null, 'Anna', pg_temp.today() - 1);
select pg_temp.task('a2700000-0000-4000-8000-000000000021', 'Ask Ben', null, null, null, null, null, null, 'Ben', pg_temp.today());

-- Closed days: a hit, a miss, a rest day, an unapproved day; the rest have no row.
select pg_temp.day(pg_temp.l(), 'hit', true, 5, 4);
select pg_temp.day(pg_temp.l() + 1, 'miss', true, 4, 2);
select pg_temp.day(pg_temp.l() + 2, 'rest', false, 0, 0);
select pg_temp.day(pg_temp.l() + 3, 'miss', false, 3, 0);

-- --- Sync, as the owner --------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"27000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select public.apply_changes('[{"id": "c2700000-0000-4000-8000-0000000000f1", "entity": "setting", "row_id": "27000000-0000-4000-8000-000000000001",
  "edited_at": "2027-01-01T10:00:00Z", "source": "owner", "fields": {"review_day": 5, "review_time": "16:30"}}]'::jsonb);
select results_eq(
  $$ select review_day::int, review_time::text from public.owner_settings where owner_id = '27000000-0000-4000-8000-000000000001' $$,
  $$ values (5, '16:30:00') $$,
  'the review day and time sync as settings');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2700000-0000-4000-8000-0000000000f2", "entity": "setting", "row_id": "27000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "ai", "fields": {"review_time": "09:00"}}]'::jsonb) $$,
  '22023', 'the AI may not change the weekly review time', 'the AI may not set the review time');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2700000-0000-4000-8000-0000000000f3", "entity": "setting", "row_id": "27000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"review_day": 8}}]'::jsonb) $$,
  '22023', 'review_day must be 1 to 7', 'a review day outside 1–7 is refused');

-- The review row: created on the shared id with its week, opened and finished once each.
create temporary table rid as select sync.weekly_review_id('27000000-0000-4000-8000-000000000001', pg_temp.l()) as id;
grant select on rid to authenticated;
create function pg_temp.review_change(id uuid, fields jsonb, at text, source text default 'owner') returns jsonb language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'entity', 'weekly_review', 'row_id', id,
    'edited_at', at, 'source', source, 'fields', fields)))
$$;
select pg_temp.review_change((select id from rid), jsonb_build_object('week_start', pg_temp.l(), 'opened_at', '2027-01-01T10:00:00Z', 'finished_at', '2027-01-01T10:05:00Z'), '2027-01-01T10:05:00Z');
select results_eq(
  $$ select id, week_start, opened_at, finished_at from public.weekly_reviews $$,
  $$ select (select id from rid), pg_temp.l(), '2027-01-01T10:00:00Z'::timestamptz, '2027-01-01T10:05:00Z'::timestamptz $$,
  'a review is created on the shared id of its owner and week');
select throws_ok(
  $$ select pg_temp.review_change(gen_random_uuid(), jsonb_build_object('week_start', pg_temp.l() - 7), '2027-01-01T10:00:00Z') $$,
  '22023', 'a weekly review''s id must be the shared id of its owner and week', 'any other id is refused');
select pg_temp.review_change((select id from rid), '{"finished_at": "2027-01-02T09:00:00Z"}', '2027-01-02T09:00:00Z');
select is((select finished_at from public.weekly_reviews), '2027-01-01T10:05:00Z'::timestamptz, 'finished_at: the first write wins');
select throws_ok(
  $$ select pg_temp.review_change((select id from rid), '{"summary_text": "mine"}', '2027-01-02T09:00:00Z') $$,
  '22023', 'unknown weekly review field: summary_text', 'the server''s fields cannot be synced');
select throws_ok(
  $$ select pg_temp.review_change((select id from rid), '{"opened_at": "2027-01-02T09:00:00Z"}', '2027-01-02T09:00:00Z', 'ai') $$,
  '22023', 'the AI may not change a weekly review', 'the AI never writes a review');

-- Review fix F1 (20270109130000_weekly_review_grants.sql): no way around the sync rules through the API.
select throws_ok($$ update public.weekly_reviews set summary_text = 'mine' $$, '42501', null,
  'the owner cannot write the server''s fields directly');
select throws_ok($$ update public.weekly_reviews set week_start = week_start - 7 $$, '42501', null,
  'the owner cannot move a review''s week directly');
select throws_ok($$ insert into public.weekly_reviews (id, week_start, summary_status) values (gen_random_uuid(), pg_temp.l() - 14, 'ok') $$,
  '42501', null, 'the owner cannot insert a summary directly');

select set_config('request.jwt.claims', '{"sub":"27000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is_empty($$ select 1 from public.weekly_reviews $$, 'another owner sees no reviews');
-- The row is invisible to them, so it can only be a new row of theirs, which needs their own id.
select throws_ok(
  $$ select pg_temp.review_change((select id from rid), jsonb_build_object('week_start', pg_temp.l(), 'opened_at', '2027-01-02T09:00:00Z'), '2027-01-02T09:00:00Z') $$,
  '22023', null, 'another owner cannot change a review');

-- --- Figures, as the owner -------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"27000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is((pg_temp.figures() ->> 'completed')::int, ((public.report_summary('week') -> 'periods' -> 6) ->> 'completed')::int,
  'completed agrees with report_summary for the week');
select is(pg_temp.figures() -> 'postpones' -> 'count', (public.report_summary('week') -> 'periods' -> 6) -> 'postpones' -> 'count',
  'postpones agree with report_summary for the week');
select is((pg_temp.figures() ->> 'completed')::int, 9, 'every done task counts, including one deleted after it was done');
select is(
  (select array_agg(w ->> 'title' order by n) from jsonb_array_elements(pg_temp.figures() -> 'wins') with ordinality as e(w, n)),
  array['Q1 win', 'Q2 win', 'Q2 project', 'Due later', 'Promised'],
  'wins: Q1, then Q2 newest first, then a kept promise; top 5');
select is(
  (select array_agg((w ->> 'quadrant')::int order by n) from jsonb_array_elements(pg_temp.figures() -> 'wins') with ordinality as e(w, n)),
  array[1, 2, 2, 2, 4],
  'the quadrant is as of the completion day (a task due 5 days later was not urgent then)');
select is((pg_temp.figures() ->> 'wins_total')::int, 8, 'wins_total counts every done task still there');
select is(
  (select array_agg((s ->> 'title') || ' ' || (s ->> 'count') || ' ' || (s ->> 'days') order by n)
   from jsonb_array_elements(pg_temp.figures() -> 'slipped') with ordinality as e(s, n)),
  array['A slipped 2 2', 'G slipped far 1 5', 'E tie 1 3', 'F tie 1 3'],
  'slipped: open tasks postponed in the week (not B, C or D), most postpones, then days, then title');
select is((pg_temp.figures() ->> 'slipped_total')::int, 4, 'slipped_total');
select is(pg_temp.figures() -> 'planned',
  '{"planned": 9, "done": 6, "hit": 1, "missed": 1, "rest": 1, "freeze": 0, "off": 0, "unplanned": 4}'::jsonb,
  'planned vs done as plannedVsDone: an unapproved day and days without a row are unplanned');
select results_eq(
  $$ select (pg_temp.figures() ->> 'late_follow_ups')::int, pg_temp.figures() -> 'projects_done' -> 0 ->> 'name' $$,
  $$ values (1, 'Website') $$,
  'one late follow-up (not the one due today); the project finished in the week');
select throws_ok($$ select public.weekly_review(pg_temp.l() + 1) $$, '22023', 'week must start on a Monday', 'a week starts on a Monday');
-- Phase 4 (20270109120000_weekly_review_wins.sql): every win, in the same order, for "and N more".
select is(
  (select array_agg(w ->> 'title' order by n) from jsonb_array_elements(public.weekly_review_wins(pg_temp.l())) with ordinality as e(w, n)),
  array['Q1 win', 'Q2 win', 'Q2 project', 'Due later', 'Promised', 'D done', 'Alpha', 'Zeta'],
  'weekly_review_wins: every win of the week in the figures'' order (the rest newest first, then title)');
select is(jsonb_array_length(pg_temp.figures() -> 'wins'), 5, 'weekly_review still lists the top 5');
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select public.weekly_review(pg_temp.l()) $$, '42501', 'sign in first', 'no caller, no figures');
select throws_ok($$ select public.weekly_review_wins(pg_temp.l()) $$, '42501', 'sign in first', 'no caller, no wins');

-- --- The job -----------------------------------------------------------------------------------

reset role;
-- 11: the moment was 5 minutes ago. 12: same, but the review was finished before it. 13: the
-- moment was 3 hours ago (a missed run, or a day moved earlier this week).
create temporary table j as
  select '27000000-0000-4000-8000-000000000011'::uuid as owner, date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '5 minutes') as at
  union all select '27000000-0000-4000-8000-000000000012', date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '5 minutes')
  union all select '27000000-0000-4000-8000-000000000013', date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '3 hours');
insert into public.owner_settings (owner_id, review_day, review_time, field_edited_at, field_source)
select owner, extract(isodow from at::date)::smallint, at::time, '{}', '{}' from j;
insert into public.weekly_reviews (id, owner_id, week_start, finished_at)
select sync.weekly_review_id(owner, date_trunc('week', at)::date), owner, date_trunc('week', at)::date, now() - interval '1 hour'
from j where owner = '27000000-0000-4000-8000-000000000012';

select jobs.weekly_summary_due(false);

select results_eq(
  $$ select w.owner_id, w.week_start, w.summary_status, w.figures ->> 'week_start' from public.weekly_reviews w join j on j.owner = w.owner_id
     where w.summarised_at is not null order by 1 $$,
  $$ select owner, date_trunc('week', at)::date, 'pending', date_trunc('week', at)::date::text from j order by 1 $$,
  'each owner whose moment passed gets the week''s summary, waiting for its text');
select results_eq(
  $$ select s.owner_id, s.kind, s.task_id, s.fire_at from public.reminder_sends s join j on j.owner = s.owner_id $$,
  $$ select owner, 'weekly_summary', null::uuid, at at time zone 'Europe/Warsaw' from j where owner = '27000000-0000-4000-8000-000000000011' $$,
  'one push, at the moment, without a task: none for a finished review or a moment hours old');

-- Mark the texts written: a week summarised again would be 'pending' again.
update public.weekly_reviews set summary_status = 'ok' where owner_id in (select owner from j);
update public.owner_settings set review_time = review_time + interval '3 minutes' where owner_id = '27000000-0000-4000-8000-000000000011';
select jobs.weekly_summary_due(false);
select is((select count(*)::int from public.reminder_sends s join j on j.owner = s.owner_id), 1,
  'a second run, even with the time moved later, adds no second push');
select is_empty(
  $$ select 1 from public.weekly_reviews w join j on j.owner = w.owner_id where w.summary_status <> 'ok' $$,
  'a week is summarised once');
update public.weekly_reviews set summary_status = 'pending' where owner_id in (select owner from j);

-- Review fix F10: the day moved to one earlier this week, after last week was summarised as
-- usual. This week's summary is made at once; a push only if that moment is under 2 hours old
-- (on a Monday just after midnight the earliest moment this week is that recent).
-- A new owner here, so the earlier runs made nothing for them.
insert into auth.users (id, aud, role, email)
values ('27000000-0000-4000-8000-000000000014', 'authenticated', 'authenticated', 'wr-moved@example.com');
create temporary table m as
  select greatest(date_trunc('week', now() at time zone 'Europe/Warsaw') + interval '1 minute',
                  date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '3 hours')) as at;
insert into public.owner_settings (owner_id, review_day, review_time, field_edited_at, field_source)
select '27000000-0000-4000-8000-000000000014', extract(isodow from at::date)::smallint, at::time, '{}', '{}' from m;
insert into public.weekly_reviews (id, owner_id, week_start, summarised_at, summary_status)
select sync.weekly_review_id('27000000-0000-4000-8000-000000000014', date_trunc('week', at)::date - 7),
       '27000000-0000-4000-8000-000000000014', date_trunc('week', at)::date - 7, now() - interval '5 days', 'ok'
from m;
select jobs.weekly_summary_due(false);
select results_eq(
  $$ select week_start, summary_status from public.weekly_reviews
     where owner_id = '27000000-0000-4000-8000-000000000014' and summarised_at > now() - interval '1 minute' $$,
  $$ select date_trunc('week', at)::date, 'pending' from m $$,
  'a review day moved earlier this week makes this week''s summary at once');
select is(
  (select count(*)::int from public.reminder_sends where owner_id = '27000000-0000-4000-8000-000000000014'),
  (select case when at at time zone 'Europe/Warsaw' > now() - interval '2 hours' then 1 else 0 end from m),
  'and pushes only if that moment is under 2 hours old');

-- Review fix F2 (20270109140000_weekly_summary_health.sql): the hourly run says when the text is
-- stuck. 11: still pending 2 hours after its summary. 12: failed. 13: written.
update public.weekly_reviews set summarised_at = now() - interval '2 hours' where owner_id = '27000000-0000-4000-8000-000000000011';
update public.weekly_reviews set summary_status = 'failed' where owner_id = '27000000-0000-4000-8000-000000000012';
update public.weekly_reviews set summary_status = 'ok' where owner_id = '27000000-0000-4000-8000-000000000013';
select jobs.weekly_summary_due(true);
select ok(
  exists (select 1 from public.job_runs where owner_id = '27000000-0000-4000-8000-000000000011' and job_name = 'weekly-summary'
          and status = 'failed' and detail like 'Summary text not written for week of % (still waiting an hour after the summary)'),
  'a text still pending an hour after the summary makes the hourly run failed');
select ok(
  exists (select 1 from public.job_runs where owner_id = '27000000-0000-4000-8000-000000000012' and job_name = 'weekly-summary'
          and status = 'failed' and detail like 'Summary text not written for week of % (Retry on the weekly review)'),
  'a failed text keeps the hourly run failed, so the warning does not clear by itself');
select results_eq(
  $$ select status, detail from public.job_runs where owner_id = '27000000-0000-4000-8000-000000000013' and job_name = 'weekly-summary' $$,
  $$ values ('ok', 'Checking for the weekly summary every 5 minutes') $$,
  'with the text written the hourly run is ok');
update public.weekly_reviews set summary_status = 'pending', summarised_at = now() where owner_id in (select owner from j);

-- Missing setup is a failed run, not a silent gap.
delete from vault.secrets where name = 'kairos_weekly_summary_url';
select jobs.weekly_summary_due(false);
select ok(
  exists (select 1 from public.job_runs where owner_id = '27000000-0000-4000-8000-000000000011' and job_name = 'weekly-summary'
          and status = 'failed' and detail like 'Not set up: Vault secrets kairos_weekly_summary_url%'),
  'without the function URL the job records a failed run');

select is(sync.weekly_review_id('27000000-0000-4000-8000-000000000001', '2027-01-04'), '1275da4d-ea42-4eb3-9efb-e191c537645b'::uuid,
  'the shared id matches the device''s (weeklyReviewId)');
select throws_ok(
  $$ insert into public.reminder_sends (owner_id, task_id, kind, fire_at)
     values ('27000000-0000-4000-8000-000000000001', 'a2700000-0000-4000-8000-00000000000a', 'weekly_summary', now()) $$,
  '23514', null, 'a weekly summary push has no task');

select * from finish();
rollback;
