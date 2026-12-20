-- S-11 review F4: "Back to me" on an overdue waiting task clears the person and moves the due
-- date to today in one owner change. The waiting time was the other person's, so a move in the
-- change that ends waiting is not a postponement either: skip when the task was waiting before
-- the change as well as after it. Otherwise the body is 20261228090000_waiting_for.sql's.

create or replace function public.record_owner_postponement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_rollover uuid;
begin
  if old.due_date is null or new.due_date is null or new.due_date <= old.due_date
     or coalesce(new.field_source ->> 'due_date', '') <> 'owner'
     or new.waiting_for is not null or old.waiting_for is not null then
    return null;
  end if;

  -- "Move to…": the task was rolled over today and still sits on the date the roll-over chose.
  -- It replaces the AI's date once; a further move is the owner's own new postponement.
  v_today := sync.owner_today(new.owner_id);
  select p.id into v_rollover
  from public.postponements p
  where p.task_id = new.id
    and p.kind = 'auto'
    and p.to_date = old.due_date
    and p.rescheduled_at is null
    and (p.created_at at time zone sync.owner_time_zone(new.owner_id))::date = v_today
    and not exists (
      select 1 from public.postponements later
      where later.task_id = p.task_id and later.created_at > p.created_at
    )
  order by p.created_at desc
  limit 1;

  if v_rollover is not null then
    update public.postponements set to_date = new.due_date, rescheduled_at = now() where id = v_rollover;
  else
    insert into public.postponements (owner_id, task_id, from_date, to_date, kind)
    values (new.owner_id, new.id, old.due_date, new.due_date, 'owner');
  end if;
  return null;
end;
$$;
