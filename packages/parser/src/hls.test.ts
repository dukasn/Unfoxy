import { describe, expect, it } from 'vitest';
import { parseHlsManifest, resolveUrl } from './index.js';

describe('resolveUrl', () => {
  it('resolves relative paths, root-relative paths, and parent segments', () => {
    expect(resolveUrl('https://cdn.example.com/videos/hd/master.m3u8', '720p/index.m3u8')).toBe(
      'https://cdn.example.com/videos/hd/720p/index.m3u8',
    );
    expect(resolveUrl('https://cdn.example.com/videos/hd/master.m3u8', '../audio/en.m3u8')).toBe(
      'https://cdn.example.com/videos/audio/en.m3u8',
    );
    expect(resolveUrl('https://cdn.example.com/videos/hd/master.m3u8', '/keys/stream.key')).toBe(
      'https://cdn.example.com/keys/stream.key',
    );
  });
});

describe('parseHlsManifest', () => {
  it('parses a master playlist with variants and audio renditions', () => {
    const master = `
      #EXTM3U
      #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"
      #EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aac"
      720p/playlist.m3u8
      #EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,FRAME-RATE=60,AUDIO="aac"
      1080p/playlist.m3u8
    `;

    const parsed = parseHlsManifest(master, 'https://cdn.example.com/streams/master.m3u8');

    expect(parsed.protocol).toBe('hls');
    expect(parsed.kind).toBe('master');
    expect(parsed.variants).toHaveLength(2);
    expect(parsed.variants[0]).toMatchObject({
      bandwidth: 3500000,
      resolution: { width: 1920, height: 1080 },
      frameRate: 60,
      url: 'https://cdn.example.com/streams/1080p/playlist.m3u8',
    });
    expect(parsed.audioRenditions[0]).toMatchObject({
      groupId: 'aac',
      language: 'en',
      isDefault: true,
      url: 'https://cdn.example.com/streams/audio/en.m3u8',
    });
  });

  it('parses a VOD media playlist with init map and byte ranges', () => {
    const media = `
      #EXTM3U
      #EXT-X-TARGETDURATION:6
      #EXT-X-MAP:URI="init.mp4"
      #EXTINF:6.000,
      #EXT-X-BYTERANGE:1024@0
      seg.mp4
      #EXTINF:4.500,
      #EXT-X-BYTERANGE:2048
      seg.mp4
      #EXT-X-ENDLIST
    `;

    const parsed = parseHlsManifest(media, 'https://cdn.example.com/streams/1080p/index.m3u8');

    expect(parsed.kind).toBe('media');
    expect(parsed.isLive).toBe(false);
    expect(parsed.totalDuration).toBeCloseTo(10.5);
    expect(parsed.segments).toEqual([
      {
        index: 0,
        url: 'https://cdn.example.com/streams/1080p/seg.mp4',
        duration: 6,
        byteRange: { length: 1024, offset: 0 },
        initSegmentUrl: 'https://cdn.example.com/streams/1080p/init.mp4',
      },
      {
        index: 1,
        url: 'https://cdn.example.com/streams/1080p/seg.mp4',
        duration: 4.5,
        byteRange: { length: 2048, offset: 1024 },
        initSegmentUrl: 'https://cdn.example.com/streams/1080p/init.mp4',
      },
    ]);
  });

  it('parses initialization byte ranges and only infers offsets for the same media resource', () => {
    const media = `
      #EXTM3U
      #EXT-X-MAP:URI="muxed.mp4",BYTERANGE="32@0"
      #EXTINF:2,
      #EXT-X-BYTERANGE:100@32
      muxed.mp4
      #EXTINF:2,
      #EXT-X-BYTERANGE:200
      muxed.mp4
      #EXTINF:2,
      #EXT-X-BYTERANGE:50
      other.mp4
      #EXT-X-ENDLIST
    `;

    const parsed = parseHlsManifest(media, 'https://cdn.example.com/video/index.m3u8');

    expect(parsed.segments.map((segment) => ({ byteRange: segment.byteRange, initSegmentByteRange: segment.initSegmentByteRange })))
      .toEqual([
        { byteRange: { offset: 32, length: 100 }, initSegmentByteRange: { offset: 0, length: 32 } },
        { byteRange: { offset: 132, length: 200 }, initSegmentByteRange: { offset: 0, length: 32 } },
        { byteRange: undefined, initSegmentByteRange: { offset: 0, length: 32 } },
      ]);
  });
});
