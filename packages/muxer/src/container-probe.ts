export type DetectedContainer = 'mp4' | 'ts';

const ISO_BMFF_BOXES = ['ftyp', 'styp', 'moov', 'moof', 'sidx'] as const;
const MPEG_TS_SYNC_BYTE = 0x47;
const MPEG_TS_PACKET_STRIDE = 188;

/**
 * Inspects leading bytes of a segment (or init segment) to determine whether the
 * payload is ISO BMFF (`mp4`) or MPEG-2 Transport Stream (`ts`), falling back
 * to `hasInitSegment` when neither signature is present.
 */
export function detectSegmentContainer(
  bytes: Uint8Array | undefined,
  hasInitSegment: boolean,
): DetectedContainer {
  if (bytes && bytes.byteLength >= 8) {
    const boxType = String.fromCharCode(bytes[4]!, bytes[5]!, bytes[6]!, bytes[7]!);
    if (ISO_BMFF_BOXES.includes(boxType as (typeof ISO_BMFF_BOXES)[number])) {
      return 'mp4';
    }
  }

  if (bytes && bytes.byteLength >= 1 && bytes[0] === MPEG_TS_SYNC_BYTE) {
    if (bytes.byteLength <= MPEG_TS_PACKET_STRIDE || bytes[MPEG_TS_PACKET_STRIDE] === MPEG_TS_SYNC_BYTE) {
      return 'ts';
    }
  }

  return hasInitSegment ? 'mp4' : 'ts';
}
