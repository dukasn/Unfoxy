import type { ByteRange } from '@unfoxy/shared';

export function byteRangeHeader(range: ByteRange): string {
  return `bytes=${range.offset}-${range.offset + range.length - 1}`;
}

/** Normalize 206 responses and servers that ignore Range and return a full 200 body. */
export function selectByteRangeResponse(
  bytes: Uint8Array,
  status: number,
  contentRange: string | null,
  range?: ByteRange,
): Uint8Array {
  if (!range) return bytes;
  if (range.length <= 0 || range.offset < 0) throw new Error('Invalid media byte range.');

  if (status === 206) {
    if (contentRange) {
      const match = /^bytes\s+(\d+)-(\d+)\/(?:\d+|\*)$/i.exec(contentRange.trim());
      const start = Number(match?.[1]);
      const end = Number(match?.[2]);
      if (!match || start !== range.offset || end < start) {
        throw new Error('The server returned a different media byte range than requested.');
      }
      if (end - start + 1 < range.length) throw new Error('The server returned an incomplete media byte range.');
    }
    if (bytes.byteLength < range.length) throw new Error('The server returned an incomplete media byte range.');
    return bytes.slice(0, range.length);
  }

  if (status === 200) {
    const endExclusive = range.offset + range.length;
    if (bytes.byteLength < endExclusive) throw new Error('The server returned an incomplete media file for a byte range.');
    return bytes.slice(range.offset, endExclusive);
  }

  throw new Error(`Range request failed (${status}).`);
}
