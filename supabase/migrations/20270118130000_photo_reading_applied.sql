-- S-14 review fix (F2): a reading whose changes were written (its ai_changes batch exists) but
-- that never finished is closed as done. It is not read again, and not reported as failed.
-- This happens when finish_photo_reading fails after apply_photo_reading committed. Before the
-- fix, the sweep reclaimed such a reading (a second vision call, discarded by already_applied)
-- or, on its last attempt, failed it ("didn't finish in time") while the task held the changes.
-- Only readings no call is working on are closed: queued, or running with a stale claim.

create or replace function public.claim_photo_reading(p_reading uuid default null, p_sweep boolean default false)
returns setof public.photo_readings
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not p_sweep and p_reading is null then
    raise exception 'name a reading, or sweep' using errcode = '22023';
  end if;

  update public.photo_readings r set
    status = 'done',
    error = null
  where (p_sweep or r.id = p_reading)
    and (r.status = 'queued' or (r.status = 'running' and r.claimed_at < now() - interval '3 minutes'))
    and exists (select 1 from public.ai_changes a where a.batch_id = r.id);

  if p_sweep then
    update public.photo_readings r set
      status = 'failed',
      error = coalesce(r.error, 'Reading the photo didn''t finish in time.')
    where r.status = 'running' and r.claimed_at < now() - interval '3 minutes' and r.attempt >= 2;
  end if;

  return query
    update public.photo_readings r set
      status = 'running',
      attempt = r.attempt + 1,
      claimed_at = now()
    where r.id in (
      select c.id from public.photo_readings c
      where (p_sweep or c.id = p_reading)
        and (c.status = 'queued'
             or (c.status = 'running' and c.claimed_at < now() - interval '3 minutes' and c.attempt < 2))
      order by c.created_at
      limit case when p_sweep then 3 else 1 end
      for update skip locked
    )
    returning r.*;
end;
$$;
