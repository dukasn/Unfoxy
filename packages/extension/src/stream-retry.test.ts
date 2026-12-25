import { describe, expect, it, vi } from 'vitest';
import type { MediaSegment } from '@unfoxy/shared';
import { fetchSegmentsWithTokenRefresh, isExpiredTokenHttpError } from './stream-retry.js';

describe('stream-retry', () => {
  it('detects 401/403/410 token expiry status errors', () => {
    expect(isExpiredTokenHttpError(new Error('Request failed (403) for https://cdn.test/seg-1.m4s'))).toBe(true);
    expect(isExpiredTokenHttpError(new Error('Request failed (410) for https://cdn.test/seg-1.m4s'))).toBe(true);
    expect(isExpiredTokenHttpError(new Error('Request failed (404) for https://cdn.test/seg-1.m4s'))).toBe(false);
  });

  it('refreshes playlist tokens once on 403 and continues segment download', async () => {
    const oldSegments: MediaSegment[] = [
      { index: 0, url: 'https://cdn.test/seg-0.m4s?h=old', duration: 4 },
      { index: 1, url: 'https://cdn.test/seg-1.m4s?h=old', duration: 4 },
    ];
    const freshSegments: MediaSegment[] = [
      { index: 0, url: 'https://cdn.test/seg-0.m4s?h=new', duration: 4 },
      { index: 1, url: 'https://cdn.test/seg-1.m4s?h=new', duration: 4 },
    ];

    const fetchBytes = vi.fn(async (url: string) => {
      if (url.includes('seg-1') && url.includes('h=old')) {
        throw new Error(`Request failed (403) for ${url}`);
      }
      return new Uint8Array([1, 2, 3]);
    });
    const refreshPlaylist = vi.fn(async () => freshSegments);
    const onSegment = vi.fn();

    const chunks: Uint8Array[] = [];
    for await (const chunk of fetchSegmentsWithTokenRefresh({
      segments: oldSegments,
      tabId: 1,
      fetchBytes,
      refreshPlaylist,
      onSegment,
    })) {
      chunks.push(chunk);
    }

    expect(refreshPlaylist).toHaveBeenCalledOnce();
    expect(chunks).toHaveLength(2);
    expect(onSegment).toHaveBeenCalledTimes(2);
    expect(fetchBytes).toHaveBeenLastCalledWith('https://cdn.test/seg-1.m4s?h=new', 1, undefined, undefined);
  });
});
