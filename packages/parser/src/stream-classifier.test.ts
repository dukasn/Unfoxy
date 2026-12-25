import { describe, expect, it } from 'vitest';
import { classifyMediaCandidate, isMediaFragmentUrl } from './stream-classifier.js';

describe('stream-classifier', () => {
  it('rejects fMP4 .m4s segments even when served with Content-Type: video/mp4', () => {
    const url =
      'https://hv-h.examplecdn.test/hls/c6541/videos/720P_4000K.mp4/seg-27-v1-a1.m4s?h=abc&e=123';
    expect(isMediaFragmentUrl(url)).toBe(true);
    expect(
      classifyMediaCandidate({ url, mimeType: 'video/mp4; codecs="avc1.64001f"' }),
    ).toEqual({ kind: 'ignore', reason: 'fragment-url' });
  });

  it('rejects chunked/init/range URLs disguised as video/mp4', () => {
    expect(
      classifyMediaCandidate({ url: 'https://cdn.example.test/v1/chunk-004.mp4', mimeType: 'video/mp4' }),
    ).toEqual({ kind: 'ignore', reason: 'fragment-url' });
    expect(
      classifyMediaCandidate({ url: 'https://cdn.example.test/v1/init-v1.mp4', mimeType: 'video/mp4' }),
    ).toEqual({ kind: 'ignore', reason: 'fragment-url' });
    expect(
      classifyMediaCandidate({
        url: 'https://cdn.example.test/videoplayback?itag=137&range=0-524287',
        mimeType: 'video/mp4',
      }),
    ).toEqual({ kind: 'ignore', reason: 'fragment-url' });
  });

  it('recognizes known segments before direct classification', () => {
    const url = 'https://cdn.example.test/custom-segment-token';
    expect(
      classifyMediaCandidate({
        url,
        mimeType: 'video/mp4',
        knownSegmentUrls: new Set([url]),
      }),
    ).toEqual({ kind: 'ignore', reason: 'known-segment' });
  });

  it('detects manifests and full standalone direct videos accurately', () => {
    expect(
      classifyMediaCandidate({ url: 'https://cdn.example.test/master.m3u8?token=1' }),
    ).toEqual({ kind: 'manifest', protocol: 'hls', format: 'm3u8' });
    expect(
      classifyMediaCandidate({ url: 'https://cdn.example.test/stream', mimeType: 'application/dash+xml' }),
    ).toEqual({ kind: 'manifest', protocol: 'dash', format: 'mpd' });
    expect(
      classifyMediaCandidate({ url: 'https://cdn.example.test/clip-1080p.mp4', mimeType: 'video/mp4' }),
    ).toEqual({ kind: 'direct', format: 'mp4' });
  });
});
