import { describe, expect, it } from 'vitest';
import {
  couldStartWithManifest,
  shouldProbeResponseForManifest,
  sniffManifestFormat,
} from './manifest-sniffer.js';

describe('manifest-sniffer', () => {
  it('detects HLS and DASH manifests from text regardless of extension or MIME', () => {
    expect(
      sniffManifestFormat('\uFEFF#EXTM3U\n#EXT-X-VERSION:7\n#EXTINF:4.0,\nseg-1.m4s\n'),
    ).toBe('m3u8');
    expect(
      sniffManifestFormat('<?xml version="1.0"?><MPD type="static"><Period/></MPD>'),
    ).toBe('mpd');
    expect(sniffManifestFormat('{"status":"ok"}')).toBeNull();
  });

  it('rejects binary media, oversized files, and unrelated text pings cleanly', () => {
    expect(
      shouldProbeResponseForManifest({
        url: 'https://cdn.example.test/hls/token123/master',
        mimeType: 'application/octet-stream',
        contentLength: 4096,
        requestType: 'xmlhttprequest',
      }),
    ).toBe(true);

    expect(
      shouldProbeResponseForManifest({
        url: 'https://cdn.example.test/hls/seg-1.m4s',
        mimeType: 'application/octet-stream',
      }),
    ).toBe(false);

    expect(
      shouldProbeResponseForManifest({
        url: 'https://analytics.example.test/events',
        mimeType: 'text/plain',
      }),
    ).toBe(false);

    expect(
      shouldProbeResponseForManifest({
        url: 'https://cdn.example.test/playlist/giant',
        mimeType: 'text/plain',
        contentLength: 10 * 1024 * 1024,
      }),
    ).toBe(false);
  });

  it('checks manifest signatures on leading chunks', () => {
    expect(couldStartWithManifest('  #EXTM3U\n#EXT-X-TARGETDURATION:6')).toBe(true);
    expect(couldStartWithManifest('<?xml version="1.0"?><MPD>')).toBe(true);
    expect(couldStartWithManifest('\u0000\u0000\u0018ftypmp42')).toBe(false);
  });
});
