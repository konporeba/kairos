-- S-27 review fix (F5): a weekly review created from a device no longer fails its sync batch
-- when the weekly-summary job inserts the same week's row between the device's lookup and its
-- insert; the device's change then lands on the job's row. The body is
-- 20270109090000_weekly_review.sql's with only the insert changed.

create or replace function sync.apply_weekly_review_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_fields jsonb := change -> 'fields';
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_week date;
  v_row public.weekly_reviews%rowtype;
  v_apply jsonb := '{}';
begin
  perform sync.check_change(change, array['week_start', 'opened_at', 'finished_at'], 'weekly review');
  if coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change a weekly review' using errcode = '22023';
  end if;

  select * into v_row from public.weekly_reviews w where w.id = v_id for update;
  if found then
    if v_row.owner_id is distinct from auth.uid() then
      raise exception 'a weekly review change must name the signed-in owner''s row' using errcode = '42501';
    end if;
    if v_fields ? 'week_start' and (v_fields ->> 'week_start')::date is distinct from v_row.week_start then
      raise exception 'a weekly review''s week cannot change' using errcode = '22023';
    end if;
  else
    v_week := (v_fields ->> 'week_start')::date;
    if v_week is null then
      raise exception 'a new weekly review needs week_start' using errcode = '22023';
    end if;
    if v_id is distinct from sync.weekly_review_id(auth.uid(), v_week) then
      raise exception 'a weekly review''s id must be the shared id of its owner and week' using errcode = '22023';
    end if;
    -- The job may insert the same week (same id) at the same moment: then use its row.
    insert into public.weekly_reviews (id, owner_id, week_start) values (v_id, auth.uid(), v_week)
    on conflict do nothing;
    select * into v_row from public.weekly_reviews w where w.id = v_id for update;
  end if;

  -- First write wins, per field.
  if v_fields ? 'opened_at' and v_row.opened_at is null and v_fields ->> 'opened_at' is not null then
    v_apply := v_apply || jsonb_build_object('opened_at', v_fields -> 'opened_at');
  end if;
  if v_fields ? 'finished_at' and v_row.finished_at is null and v_fields ->> 'finished_at' is not null then
    v_apply := v_apply || jsonb_build_object('finished_at', v_fields -> 'finished_at');
  end if;

  if v_apply <> '{}' then
    update public.weekly_reviews w set
      opened_at   = case when v_apply ? 'opened_at' then (v_apply ->> 'opened_at')::timestamptz else w.opened_at end,
      finished_at = case when v_apply ? 'finished_at' then (v_apply ->> 'finished_at')::timestamptz else w.finished_at end,
      field_edited_at = w.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = w.field_source || sync.stamp(v_apply, v_src)
    where w.id = v_id;
  end if;
  return v_id;
end;
$$;
