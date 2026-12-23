// The task screen's view of a photo reading (S-14): read from the server, not synced (like
// research runs), and Try again. Readings need a connection; the sweep finishes what the device
// started.
import { type PhotoReading, photoReadingOf } from '@/lib/photo-capture';
import { supabase } from '@/lib/supabase';
import { supabaseSyncApi } from '@/lib/sync-api';

const READING_COLUMNS = 'id, attachment_id, mode, status, error, created_at';

/** The task's newest reading, null when it has none, undefined when it couldn't be read (offline). */
export async function latestPhotoReading(taskId: string): Promise<PhotoReading | null | undefined> {
  try {
    const { data, error } = await supabase
      .from('photo_readings')
      .select(READING_COLUMNS)
      .eq('task_id', taskId)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data)) return undefined;
    return data.length === 0 ? null : photoReadingOf(data[0] as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

/** Messages the server gives for Try again that the owner should see as they are. */
const SHOWN_RETRY_ERRORS = new Set(['55000', '54000']);

/**
 * Try again on a failed reading: queues it again, then asks read-photo to read it now (the sweep
 * catches it otherwise). Resolves with a message when it couldn't be queued, else null.
 */
export async function retryPhotoReading(reading: Pick<PhotoReading, 'id' | 'attachmentId'>): Promise<string | null> {
  try {
    const { error } = await supabase.rpc('retry_photo_reading', { p_reading: reading.id });
    if (error) return error.code && SHOWN_RETRY_ERRORS.has(error.code) ? error.message : "Couldn't try again. Check your connection.";
  } catch {
    return "Couldn't try again. Check your connection.";
  }
  void supabaseSyncApi.readPhoto?.(reading.attachmentId);
  return null;
}
