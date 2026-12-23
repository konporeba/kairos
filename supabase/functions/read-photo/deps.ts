// The concrete HandleDeps of read-photo: the server's key (bypasses RLS, so every query filters by
// the reading's owner), Storage for the photo, Claude for the reading, ai-sort for the task.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

import { deps as sortDeps } from '../ai-sort/deps.ts';
import { sortOwnerTasks } from '../ai-sort/sort.ts';
import { inBackground } from '../_shared/background.ts';
import { createClaude } from '../_shared/claude.ts';
import { today } from '../_shared/http.ts';
import { toBase64 } from '../_shared/image.ts';
import type { HandleDeps, ReadingRow } from './handler.ts';

const DOWNLOAD_TIMEOUT_MS = 20_000;
import { readPhoto } from './read.ts';

const READING_COLUMNS = 'id,owner_id,task_id,attachment_id,mode,attempt';

export function deps(db: SupabaseClient): HandleDeps {
  const check = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
    if (error) throw new Error(`${what}: ${error.message}`);
    return data;
  };
  let claude: ReturnType<typeof createClaude> | undefined;
  return {
    async findByAttachment(attachmentId) {
      const result = await db.from('photo_readings').select('id,owner_id').eq('attachment_id', attachmentId).maybeSingle();
      return check(result, 'read reading') as Pick<ReadingRow, 'id' | 'owner_id'> | null;
    },
    async claim(readingId, sweep) {
      const result = await db.rpc('claim_photo_reading', { p_reading: readingId, p_sweep: sweep }).select(READING_COLUMNS);
      return (check(result, 'claim readings') ?? []) as unknown as ReadingRow[];
    },
    async load(reading) {
      const [task, subtasks, photo, settings] = await Promise.all([
        db.from('tasks').select('title,raw_input').eq('owner_id', reading.owner_id).eq('id', reading.task_id).is('deleted_at', null).maybeSingle(),
        db.from('tasks').select('title').eq('owner_id', reading.owner_id).eq('parent_id', reading.task_id).is('deleted_at', null).limit(100),
        db.from('task_attachments').select('file_path,mime_type,size_bytes')
          .eq('owner_id', reading.owner_id).eq('id', reading.attachment_id).is('removed_at', null).is('purged_at', null).maybeSingle(),
        db.from('owner_settings').select('time_zone').eq('owner_id', reading.owner_id).maybeSingle(),
      ]);
      const t = check(task, 'read task') as { title: string; raw_input: string } | null;
      const subs = (check(subtasks, 'read subtasks') ?? []) as { title: string }[];
      const p = check(photo, 'read attachment') as { file_path: string; mime_type: string; size_bytes: number } | null;
      const s = check(settings, 'read settings') as { time_zone: string | null } | null;
      return {
        task: t ? { title: t.title, rawInput: t.raw_input, subtasks: subs.map((x) => x.title) } : null,
        photo: p ? { filePath: p.file_path, mimeType: p.mime_type, sizeBytes: Number(p.size_bytes) } : null,
        today: today(s?.time_zone),
      };
    },
    async download(filePath) {
      // A hung download must not hold the reading until the wall clock: give up after 20 s (retried).
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('download photo: timed out')), DOWNLOAD_TIMEOUT_MS);
      });
      const { data, error } = await Promise.race([db.storage.from('attachments').download(filePath), timeout])
        .finally(() => clearTimeout(timer));
      if (error || !data) throw new Error(`download photo: ${error?.message ?? 'no data'}`);
      return toBase64(new Uint8Array(await data.arrayBuffer()));
    },
    read(input) {
      claude ??= createClaude(Deno.env.get('ANTHROPIC_API_KEY'));
      return readPhoto(claude, input);
    },
    async apply(readingId, reading) {
      return check(await db.rpc('apply_photo_reading', { p_reading: readingId, p_reading_json: reading }), 'apply reading');
    },
    async finish(readingId, status, error, model) {
      const result = await db.rpc('finish_photo_reading', { p_reading: readingId, p_status: status, p_error: error, p_model: model });
      return check(result, 'finish reading') === true;
    },
    sort(owner, taskId) {
      return inBackground(() => sortOwnerTasks(sortDeps(db), owner, { ids: [taskId], limit: 1 }), 'AI sort after a photo reading');
    },
    async owners() {
      const { data, error } = await db.auth.admin.listUsers({ perPage: 50 });
      if (error) throw new Error(`list owners: ${error.message}`);
      return data.users.map((u) => u.id);
    },
    async logRun(row) {
      check(await db.from('job_runs').insert(row), 'record sweep');
    },
    now: () => new Date(),
  };
}
