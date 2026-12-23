// Preparing a picked file for upload (S-15): its type decided from the MIME type, or from the
// extension when the picker gives none; photos (not GIFs, which may move) resized to a 2400 px
// long side and saved as JPEG 0.8; the size checked after that against the bucket's 10 MB. The
// image work and reading the file are passed in, so the rules are unit-tested without Expo.
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_NAME_MAX, ATTACHMENT_TYPES } from '@/lib/attachments';

/** The long side photos are resized to. */
export const PHOTO_LONG_SIDE = 2400;
/** JPEG quality for photos. */
export const PHOTO_QUALITY = 0.8;

/** What the image or document picker gave. */
export type PickedAsset = {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
  /** Bytes, when the picker knows. */
  size?: number | null;
  /** Web: the picked file itself. */
  file?: Blob | null;
  width?: number | null;
  height?: number | null;
};

export type PreparedAttachment = { ok: true; blob: Blob; name: string; mimeType: string; sizeBytes: number };
export type PrepareFailure = { ok: false; reason: 'too_large' | 'unsupported_type' | 'unreadable' };

export type PrepareDeps = {
  /** Resizes a photo to `longSide` and saves it as JPEG at `quality`; answers the new file's uri. */
  compressImage(asset: PickedAsset, longSide: number, quality: number): Promise<string>;
  /** Reads a uri as a Blob. */
  readBlob(uri: string): Promise<Blob>;
};

/** Photos the app recompresses (a GIF may be animated, so it is kept as it is). */
const COMPRESSED = new Set(['image/jpeg', 'image/png', 'image/webp']);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Types a picker gives when it doesn't know better: then the extension decides. */
const GENERIC = new Set(['', 'application/octet-stream', 'binary/octet-stream']);
const KNOWN = new Set(Object.keys(ATTACHMENT_TYPES));

/**
 * The bucket type of a file: its MIME type when the bucket takes it; by extension when the picker
 * gave no type, a generic one, or another text type (e.g. text/x-markdown); null otherwise, so a
 * known other type (application/zip) stays refused whatever its name.
 */
export function attachmentTypeOf(mimeType: string | null | undefined, name: string): string | null {
  const mime = (mimeType ?? '').toLowerCase().split(';')[0].trim();
  if (KNOWN.has(mime)) return mime;
  if (!GENERIC.has(mime) && !mime.startsWith('text/')) return null;
  const ext = extensionOf(name);
  for (const [type, extensions] of Object.entries(ATTACHMENT_TYPES)) {
    if (!extensions.includes(ext)) continue;
    return mime.startsWith('text/') && !type.startsWith('text/') ? null : type;
  }
  return null;
}

/** A clean file name: trimmed, path parts dropped, at most 200 characters with its extension kept. */
export function cleanName(name: string | null | undefined, fallback: string): string {
  const base = (name ?? '').split(/[\\/]/).pop()?.trim() || fallback;
  if (base.length <= ATTACHMENT_NAME_MAX) return base;
  const ext = extensionOf(base);
  const keep = ext && ext.length < 10 ? `.${ext}` : '';
  return base.slice(0, ATTACHMENT_NAME_MAX - keep.length) + keep;
}

/** The name with its extension replaced by .jpg. */
export function asJpegName(name: string): string {
  const dot = name.lastIndexOf('.');
  return cleanName(`${dot > 0 ? name.slice(0, dot) : name}.jpg`, 'photo.jpg');
}

/** Turns a picked asset into an upload-ready blob with a checked name, type and size. */
export async function prepareAttachment(asset: PickedAsset, deps: PrepareDeps): Promise<PreparedAttachment | PrepareFailure> {
  const name = cleanName(asset.name, 'file');
  const mimeType = attachmentTypeOf(asset.mimeType ?? asset.file?.type, name);
  if (!mimeType) return { ok: false, reason: 'unsupported_type' };

  if (COMPRESSED.has(mimeType)) {
    try {
      const uri = await deps.compressImage(asset, PHOTO_LONG_SIDE, PHOTO_QUALITY);
      const blob = await deps.readBlob(uri);
      if (blob.size > ATTACHMENT_MAX_BYTES) return { ok: false, reason: 'too_large' };
      if (blob.size === 0) return { ok: false, reason: 'unreadable' };
      return { ok: true, blob, name: asJpegName(name), mimeType: 'image/jpeg', sizeBytes: blob.size };
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  }

  // Not recompressed: refuse an oversize file before reading it.
  if (typeof asset.size === 'number' && asset.size > ATTACHMENT_MAX_BYTES) return { ok: false, reason: 'too_large' };
  try {
    const blob = asset.file ?? (await deps.readBlob(asset.uri));
    if (blob.size > ATTACHMENT_MAX_BYTES) return { ok: false, reason: 'too_large' };
    if (blob.size === 0) return { ok: false, reason: 'unreadable' };
    return { ok: true, blob, name, mimeType, sizeBytes: blob.size };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}

/** The message for a refused file. */
export const PREPARE_MESSAGE: Record<PrepareFailure['reason'], string> = {
  too_large: 'That file is over 10 MB, the most one attachment can be. Try a smaller copy.',
  unsupported_type: 'That kind of file can’t be attached. Photos, PDFs, Word, Excel, PowerPoint and text files can.',
  unreadable: 'Couldn’t read that file. Try picking it again.',
};
