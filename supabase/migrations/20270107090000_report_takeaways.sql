-- S-26 phase 4: AI takeaways on Reports (FR-032). One stored line per range and section, written
-- only by the report-takeaways Edge Function (service role) when the owner taps "Write
-- takeaways". `inputs` holds the figures the line was written from, exactly as the device sent
-- them, so the device can tell when its numbers have changed since. The owner reads them through
-- sync (so they show on every device and offline); no client writes them. Takeaways change no
-- task, so they are not AI changes and are not logged in ai_changes.

create table public.report_takeaways (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  range text not null check (range in ('week', 'month')),
  section text not null check (section in ('completion', 'planned', 'postpones', 'estimates', 'breakdown')),
  text text not null check (length(text) between 1 and 200),
  inputs jsonb not null,
  model text not null,
  written_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, range, section)
);
comment on table public.report_takeaways is 'One AI-written line per Reports range and section (S-26), with the figures it was written from. Written by the report-takeaways function only.';
comment on column public.report_takeaways.inputs is 'The figures sent for this section, as received: the device compares them with its current ones to mark a line out of date.';

create index report_takeaways_owner_updated_at_idx on public.report_takeaways (owner_id, updated_at);

create trigger report_takeaways_set_updated_at before update on public.report_takeaways
  for each row execute function public.set_updated_at();

alter table public.report_takeaways enable row level security;

create policy "owner can read own report takeaways" on public.report_takeaways for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.report_takeaways from anon, authenticated;
grant select on public.report_takeaways to authenticated;
