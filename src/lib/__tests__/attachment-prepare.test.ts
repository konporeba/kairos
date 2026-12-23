import { ATTACHMENT_MAX_BYTES } from '@/lib/attachments';
import { asJpegName, attachmentTypeOf, cleanName, type PickedAsset, type PrepareDeps, prepareAttachment } from '@/lib/attachment-prepare';

const blobOf = (size: number, type = '') => new Blob([new Uint8Array(size)], { type });

function deps(compressedSize = 600_000): PrepareDeps & { compressed: unknown[][]; read: string[] } {
  const compressed: unknown[][] = [];
  const read: string[] = [];
  return {
    compressed,
    read,
    compressImage: async (asset, longSide, quality) => {
      compressed.push([asset.uri, longSide, quality]);
      return 'compressed://photo';
    },
    readBlob: async (uri) => {
      read.push(uri);
      return uri === 'compressed://photo' ? blobOf(compressedSize, 'image/jpeg') : blobOf(1234);
    },
  };
}

describe('attachmentTypeOf', () => {
  it('takes the bucket\'s MIME types, ignoring case and parameters', () => {
    expect(attachmentTypeOf('application/pdf', 'x')).toBe('application/pdf');
    expect(attachmentTypeOf('Text/Plain; charset=utf-8', 'x')).toBe('text/plain');
  });

  it('falls back to the extension when the type is missing or generic', () => {
    expect(attachmentTypeOf(null, 'Umowa.DOCX')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(attachmentTypeOf('application/octet-stream', 'budget.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(attachmentTypeOf('', 'scan.jpeg')).toBe('image/jpeg');
    expect(attachmentTypeOf('text/x-markdown', 'notes.md')).toBe('text/markdown');
  });

  it('refuses other types whatever the name says', () => {
    expect(attachmentTypeOf('application/zip', 'photos.zip')).toBeNull();
    expect(attachmentTypeOf('application/zip', 'sneaky.pdf')).toBeNull();
    expect(attachmentTypeOf('text/html', 'page.html')).toBeNull();
    expect(attachmentTypeOf('text/html', 'page.pdf')).toBeNull();
    expect(attachmentTypeOf(null, 'archive.rar')).toBeNull();
    expect(attachmentTypeOf(null, 'no-extension')).toBeNull();
  });
});

describe('names', () => {
  it('drops path parts and keeps the extension when cutting to 200', () => {
    expect(cleanName('C:\\Users\\me\\scan.pdf', 'file')).toBe('scan.pdf');
    expect(cleanName('   ', 'file')).toBe('file');
    const long = cleanName(`${'a'.repeat(300)}.pdf`, 'file');
    expect(long).toHaveLength(200);
    expect(long.endsWith('.pdf')).toBe(true);
  });

  it('renames a recompressed photo to .jpg', () => {
    expect(asJpegName('IMG_0001.HEIC.png')).toBe('IMG_0001.HEIC.jpg');
    expect(asJpegName('photo')).toBe('photo.jpg');
  });
});

describe('prepareAttachment', () => {
  const photo: PickedAsset = { uri: 'file://IMG_1.png', name: 'IMG_1.png', mimeType: 'image/png', width: 4032, height: 3024 };

  it('compresses photos to a 2400 px long side as JPEG 0.8 and renames them', async () => {
    const d = deps();
    expect(await prepareAttachment(photo, d)).toMatchObject({ ok: true, name: 'IMG_1.jpg', mimeType: 'image/jpeg', sizeBytes: 600_000 });
    expect(d.compressed).toEqual([['file://IMG_1.png', 2400, 0.8]]);
  });

  it('checks 10 MB after compression', async () => {
    expect(await prepareAttachment({ ...photo, size: 25_000_000 }, deps(900_000))).toMatchObject({ ok: true, sizeBytes: 900_000 });
    expect(await prepareAttachment(photo, deps(ATTACHMENT_MAX_BYTES + 1))).toEqual({ ok: false, reason: 'too_large' });
  });

  it('does not recompress a GIF', async () => {
    const d = deps();
    const result = await prepareAttachment({ uri: 'file://cat.gif', name: 'cat.gif', mimeType: 'image/gif', size: 1234 }, d);
    expect(result).toMatchObject({ ok: true, name: 'cat.gif', mimeType: 'image/gif', sizeBytes: 1234 });
    expect(d.compressed).toEqual([]);
  });

  it('passes other files through, using the picked File on the web', async () => {
    const d = deps();
    const file = blobOf(5000, 'application/pdf');
    expect(await prepareAttachment({ uri: 'blob:x', name: 'Faktura.pdf', file }, d)).toMatchObject({
      ok: true, name: 'Faktura.pdf', mimeType: 'application/pdf', sizeBytes: 5000,
    });
    expect(d.read).toEqual([]);
  });

  it('refuses an oversize file before reading it, an unsupported type, and an unreadable file', async () => {
    const d = deps();
    expect(await prepareAttachment({ uri: 'file://big.pdf', name: 'big.pdf', mimeType: 'application/pdf', size: ATTACHMENT_MAX_BYTES + 1 }, d)).toEqual({ ok: false, reason: 'too_large' });
    expect(d.read).toEqual([]);
    expect(await prepareAttachment({ uri: 'file://a.zip', name: 'a.zip', mimeType: 'application/zip' }, d)).toEqual({ ok: false, reason: 'unsupported_type' });
    const failing: PrepareDeps = { ...d, readBlob: async () => { throw new Error('gone'); } };
    expect(await prepareAttachment({ uri: 'file://a.pdf', name: 'a.pdf', mimeType: 'application/pdf' }, failing)).toEqual({ ok: false, reason: 'unreadable' });
    expect(await prepareAttachment({ uri: 'file://empty.txt', name: 'empty.txt', mimeType: 'text/plain', file: blobOf(0) }, d)).toEqual({ ok: false, reason: 'unreadable' });
  });
});
