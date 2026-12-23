-- S-14 review fix (F7): defence in depth for photo readings.
-- * read_mode only on a JPEG, PNG or WebP attachment, at the table (sync.apply_task_attachment_change
--   already refused others, but read_mode is insertable directly through the API by the owner).
-- * A 'new' reading (may set the title and suggest "keep?") only for a task captured as a photo;
--   on any other task it is queued as 'add', which never touches the title.

alter table public.task_attachments
  add constraint task_attachments_read_mode_image
  check (read_mode is null or mime_type in ('image/jpeg', 'image/png', 'image/webp'));

create or replace function sync.queue_photo_reading()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.photo_readings (owner_id, task_id, attachment_id, mode)
  select new.owner_id, new.task_id, new.id,
         case when new.read_mode = 'new' and t.capture_kind is distinct from 'photo' then 'add' else new.read_mode end
  from public.tasks t
  where t.id = new.task_id
  on conflict (attachment_id) do nothing;
  return null;
end;
$$;
