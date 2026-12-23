// The Storage half of attachments (S-15): uploads into the private bucket, the owner's storage
// used, and short-lived signed links made only when the owner opens a file (no prefetch: egress).
import { type UploadResult, uploadFailure } from '@/lib/attachment-queue-core';
import { supabase } from '@/lib/supabase';

const BUCKET = 'attachments';
/** How long an opened file's link works. */
export const SIGNED_URL_SECONDS = 600;

/** Uploads a file to its path; never replaces one (upsert off). */
export async function uploadFile(path: string, blob: Blob, contentType: string): Promise<UploadResult> {
  try {
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType, upsert: false, cacheControl: '3600' });
    return error ? uploadFailure(error) : { ok: true };
  } catch (error) {
    return uploadFailure(error);
  }
}

/** Bytes the owner's attachment files take; null when it can't be read now. */
export async function fetchStorageUsed(): Promise<number | null> {
  try {
    const { data, error } = await supabase.rpc('attachment_storage_used');
    if (error) return null;
    const bytes = Number(data);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}

/** A link to the file for 10 minutes; with `download`, saved under that name. Null when offline or refused. */
export async function signedUrl(path: string, download?: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(path, SIGNED_URL_SECONDS, download ? { download } : undefined);
    return error || !data?.signedUrl ? null : data.signedUrl;
  } catch {
    return null;
  }
}
