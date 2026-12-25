import { describe, expect, it } from 'vitest';
import type { DetectedStream, MediaSegment } from '@unfoxy/shared';
import {
  qualityOptionsForOutput,
  selectPreviewSegments,
  selectPreviewVariantUrl,
  usesDetectedStreamDownloader,
  videoOutputLabel,
} from './quality-options.js';

describe('qualityOptionsForOutput', () => {
  it('shows video variants for MP4 and resets to the first variant after switching back from MP3', () => {
    const stream = createStream();

    const initial = qualityOptionsForOutput(stream, 'mp4');
    const audio = qualityOptionsForOutput(stream, 'mp3');
    const switchedBack = qualityOptionsForOutput(stream, 'mp4');

    expect(initial.options).toEqual([
      { label: '1080p · FHD', value: 'https://cdn.example.test/1080.m3u8' },
      { label: '720p · HD', value: 'https://cdn.example.test/720.m3u8' },
    ]);
    expect(audio.options).toEqual([{ label: 'Best available', value: '' }]);
    expect(switchedBack.selectedUrl).toBe('https://cdn.example.test/1080.m3u8');
  });

  it('uses the direct MP4 URL when there are no quality variants', () => {
    const stream = { ...createStream(), variants: [], url: 'https://cdn.example.test/video.mp4' };

    expect(qualityOptionsForOutput(stream, 'mp4')).toEqual({
      options: [{ label: 'Best available', value: '' }],
      selectedUrl: 'https://cdn.example.test/video.mp4',
    });
  });

  it('picks the lowest-bandwidth non-audio variant for fast thumbnail previews', () => {
    const variants = [
      { id: '1080', url: 'https://cdn.example.test/1080.m3u8', bandwidth: 5_000_000, label: '1080p', resolution: { width: 1920, height: 1080 }, codecs: 'avc1.640028,mp4a.40.2' },
      { id: 'audio', url: 'https://cdn.example.test/audio.m3u8', bandwidth: 128_000, label: 'Audio', codecs: 'mp4a.40.2' },
      { id: '270', url: 'https://cdn.example.test/270.m3u8', bandwidth: 600_000, label: '270p', resolution: { width: 480, height: 270 }, codecs: 'avc1.4d401e' },
    ];
    expect(selectPreviewVariantUrl(variants, 'https://cdn.example.test/master.m3u8')).toBe('https://cdn.example.test/270.m3u8');
  });

  it('picks 1-2 preview segments for VOD and live edge', () => {
    const segs: MediaSegment[] = [
      { index: 0, url: 'https://cdn.example.test/0.ts', duration: 3 },
      { index: 1, url: 'https://cdn.example.test/1.ts', duration: 3 },
      { index: 2, url: 'https://cdn.example.test/2.ts', duration: 3 },
    ];
    expect(selectPreviewSegments(segs, false).map((s) => s.index)).toEqual([0, 1]);
    expect(selectPreviewSegments(segs, true).map((s) => s.index)).toEqual([1, 2]);
    expect(selectPreviewSegments([{ index: 0, url: 'https://cdn.example.test/0.ts', duration: 8 }, segs[1]!], false).map((s) => s.index)).toEqual([0]);
  });

  it('uses detected stream downloader and container label for direct non-MP4 streams like WEBM', () => {
    const webmStream: DetectedStream = {
      ...createStream(),
      protocol: 'direct',
      format: 'webm',
      kind: 'direct',
      url: 'https://upload.wikimedia.org/video.webm',
    };
    expect(videoOutputLabel(webmStream)).toBe('WEBM');
    expect(videoOutputLabel(createStream())).toBe('MP4');
    expect(usesDetectedStreamDownloader(webmStream, 'mp4')).toBe(true);
    expect(usesDetectedStreamDownloader(webmStream, 'mp3')).toBe(false);
    expect(usesDetectedStreamDownloader(undefined, 'mp4')).toBe(false);
  });
});

function createStream(): DetectedStream {
  return {
    id: 'stream-1',
    tabId: 1,
    groupKey: 'video',
    url: 'https://cdn.example.test/master.m3u8',
    pageUrl: 'https://video.example.test/watch/1',
    pageTitle: 'Fixture',
    title: 'Fixture',
    protocol: 'hls',
    format: 'm3u8',
    kind: 'master',
    variants: [
      { id: '1080', url: 'https://cdn.example.test/1080.m3u8', bandwidth: 4_000_000, label: '1080p · FHD' },
      { id: '720', url: 'https://cdn.example.test/720.m3u8', bandwidth: 2_000_000, label: '720p · HD' },
    ],
    audioRenditions: [],
    detectedAt: 1,
    lastSeenAt: 1,
  };
}
