-- owner_settings: the owner's preferences (first: time zone, used by S-01 to compute "today").
-- Convention for every table in `public`: RLS on, policies scoped to owner_id = auth.uid().
-- supabase/tests/rls_guard.test.sql fails if any public table is missing RLS.

create table public.owner_settings (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  time_zone text not null default 'Europe/Warsaw',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.owner_settings enable row level security;

create policy "owner can read own settings"
  on public.owner_settings for select
  to authenticated
  using (owner_id = (select auth.uid()));

create policy "owner can insert own settings"
  on public.owner_settings for insert
  to authenticated
  with check (owner_id = (select auth.uid()));

create policy "owner can update own settings"
  on public.owner_settings for update
  to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- No delete policy: the row lives as long as the owner (removed by the auth.users cascade).

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger owner_settings_set_updated_at
  before update on public.owner_settings
  for each row execute function public.set_updated_at();
