-- S-14 review fix (F1): a photo capture with no reading no longer holds AI sort for a whole day.
-- The task row reaches the server before its photo upload, so a capture with no reading row yet
-- still waits, but only for 30 minutes after the task arrived on the server (tasks.created_at,
-- a server default). After that the ai-sort sweep sorts it. Covers a photo that failed to attach,
-- was removed before it synced, or whose row the server refused. While a 'new' reading is queued
-- or running the capture waits as before (at most a day after capture).

create or replace function public.claim_ai_sort(p_owner uuid, p_ids uuid[] default null, p_force boolean default false, p_limit integer default 20)
returns setof public.tasks
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update public.tasks t set
      ai_sort_started_at = now(),
      ai_sort_claimed_at = now(),
      ai_sort_attempts = t.ai_sort_attempts + 1
    where t.id in (
      select c.id from public.tasks c
      where c.owner_id = p_owner
        and c.deleted_at is null
        and (p_ids is null or c.id = any (p_ids))
        and (p_force or (c.ai_sorted_at is null and c.completed_at is null
                         and (c.ai_sort_attempts < 5 or c.ai_sort_claimed_at < now() - interval '1 day')))
        and (c.ai_sort_started_at is null or c.ai_sort_started_at < now() - interval '3 minutes')
        -- S-14: a photo capture waits while its photo is being read, for at most a day; with no
        -- reading yet (the upload follows the task), it waits 30 minutes from reaching the server.
        and not (c.capture_kind is not distinct from 'photo'
                 and c.captured_at > now() - interval '1 day'
                 and (exists (
                        select 1 from public.photo_readings r
                        where r.task_id = c.id and r.mode = 'new' and r.status in ('queued', 'running'))
                      or (c.created_at > now() - interval '30 minutes'
                          and not exists (
                            select 1 from public.photo_readings r
                            where r.task_id = c.id and r.mode = 'new'))))
      order by c.captured_at
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning t.*;
end;
$$;
