-- job_runs: one row per finished run of a scheduled job (ok or failed), so no job can fail silently.
-- Written only by the job runner over a direct database connection (bypasses RLS);
-- the app reads it to warn when a job failed or is overdue (see src/lib/job-health.ts).

create table public.job_runs (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  job_name text not null,
  status text not null check (status in ('ok', 'failed')),
  detail text,
  started_at timestamptz not null,
  finished_at timestamptz not null default now()
);

create index job_runs_owner_job_finished_idx
  on public.job_runs (owner_id, job_name, finished_at desc);

alter table public.job_runs enable row level security;

create policy "owner can read own job runs"
  on public.job_runs for select
  to authenticated
  using (owner_id = (select auth.uid()));

-- No insert/update/delete policies: the app never writes the run log.
