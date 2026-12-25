import { describe, expect, it } from 'vitest';
import { detectSegmentContainer } from './container-probe.js';

describe('detectSegmentContainer', () => {
  it('identifies fMP4 moof/ftyp headers as mp4 even without an init segment flag', () => {
    const moof = new Uint8Array([0, 0, 0, 24, 0x6d, 0x6f, 0x6f, 0x66, 0, 0, 0, 0]);
    const ftyp = new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

    expect(detectSegmentContainer(moof, false)).toBe('mp4');
    expect(detectSegmentContainer(ftyp, false)).toBe('mp4');
  });

  it('identifies MPEG-TS 0x47 sync packets at 188-byte stride as ts', () => {
    const ts = new Uint8Array(376);
    ts[0] = 0x47;
    ts[188] = 0x47;

    expect(detectSegmentContainer(ts, false)).toBe('ts');
  });

  it('falls back to hasInitSegment when header bytes are missing or ambiguous', () => {
    expect(detectSegmentContainer(undefined, true)).toBe('mp4');
    expect(detectSegmentContainer(undefined, false)).toBe('ts');
    expect(detectSegmentContainer(new Uint8Array([1, 2, 3, 4]), true)).toBe('mp4');
  });
});
