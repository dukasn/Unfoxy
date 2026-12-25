import { describe, expect, it } from 'vitest';
import type { DetectedStream, ExtensionMessage } from '@unfoxy/shared';
import { mediaCardFromExtraction, mediaCardFromStream } from './media-card-model.js';

describe('media card adapters', () => {
  it('normalizes detected streams into the shared card contract', () => {
    const stream: DetectedStream = {
      id: 's1', tabId: 1, groupKey: 'g', url: 'https://cdn.example/video.m3u8', pageUrl: 'https://example/page',
      pageTitle: 'Page', title: 'A stream', protocol: 'hls', format: 'm3u8', kind: 'master', duration: 30,
      variants: [{ id: 'v1', url: 'https://cdn.example/720.m3u8', bandwidth: 1, label: '720p' }, { id: 'v2', url: 'https://cdn.example/480.m3u8', bandwidth: 1, label: '480p' }],
      audioRenditions: [{ groupId: 'a', name: 'English', url: 'https://cdn.example/audio.m3u8', isDefault: true }],
      detectedAt: 1, lastSeenAt: 1,
    };
    expect(mediaCardFromStream(stream)).toMatchObject({
      title: 'A stream', badge: 'HLS', summary: '2 qualities • Audio • cdn.example', durationText: '0:30',
    });
  });

  it('normalizes extractor results and host labels into the same contract', () => {
    const result: Extract<ExtensionMessage, { type: 'EXTRACT_PAGE_RESULT' }> = {
      type: 'EXTRACT_PAGE_RESULT', requestId: 'r', ok: true, title: 'YouTube clip', thumbnailUrl: 'https://img.example/thumb.jpg',
      previewUrl: 'https://media.example/preview.mp4', durationSeconds: 90,
      formats: [{ id: '1', sourceRef: 'best', label: '1080p', hasVideo: true, hasAudio: true, height: 1080 }],
    };
    expect(mediaCardFromExtraction(result, 'https://www.youtube.com/watch?v=x')).toMatchObject({
      title: 'YouTube clip', badge: 'YT', summary: '1 quality • Video • Audio • youtube.com', durationText: '1:30',
      previewUrl: 'https://media.example/preview.mp4',
    });
  });
});
