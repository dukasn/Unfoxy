import { describe, expect, it } from 'vitest';
import { byteRangeHeader, selectByteRangeResponse } from './range-response.js';

describe('HLS byte range responses', () => {
  const range = { offset: 4, length: 3 };

  it('creates an inclusive HTTP Range header', () => {
    expect(byteRangeHeader(range)).toBe('bytes=4-6');
  });

  it('accepts a matching 206 range response', () => {
    expect(selectByteRangeResponse(new Uint8Array([10, 11, 12]), 206, 'bytes 4-6/20', range))
      .toEqual(new Uint8Array([10, 11, 12]));
  });

  it('slices a 200 response from a server that ignored Range', () => {
    expect(selectByteRangeResponse(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), 200, null, range))
      .toEqual(new Uint8Array([4, 5, 6]));
  });

  it('rejects mismatched and incomplete partial responses', () => {
    expect(() => selectByteRangeResponse(new Uint8Array([1, 2, 3]), 206, 'bytes 0-2/20', range))
      .toThrow('different media byte range');
    expect(() => selectByteRangeResponse(new Uint8Array([1, 2]), 206, 'bytes 4-5/20', range))
      .toThrow('incomplete media byte range');
  });
});
