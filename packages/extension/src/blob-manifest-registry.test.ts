import { describe, expect, it } from 'vitest';
import { BlobManifestRegistry } from './blob-manifest-registry.js';

describe('BlobManifestRegistry', () => {
  it('stores per-tab blob manifests with bounded FIFO eviction and tab clearing', () => {
    const registry = new BlobManifestRegistry(2);
    registry.set(5, {
      blobUrl: 'blob:https://example.test/1',
      pageUrl: 'https://example.test/watch',
      format: 'm3u8',
      rawText: '#EXTM3U\n#EXTINF:4,\nhttps://cdn.example.test/seg-1.m4s\n',
      createdAt: 1,
    });
    registry.set(5, {
      blobUrl: 'blob:https://example.test/2',
      pageUrl: 'https://example.test/watch',
      format: 'm3u8',
      rawText: '#EXTM3U\n#EXTINF:4,\nhttps://cdn.example.test/seg-2.m4s\n',
      createdAt: 2,
    });
    registry.set(5, {
      blobUrl: 'blob:https://example.test/3',
      pageUrl: 'https://example.test/watch',
      format: 'mpd',
      rawText: '<MPD><Period/></MPD>',
      createdAt: 3,
    });

    expect(registry.get(5, 'blob:https://example.test/1')).toBeUndefined();
    expect(registry.get(5, 'blob:https://example.test/3')?.format).toBe('mpd');

    registry.clearTab(5);
    expect(registry.get(5, 'blob:https://example.test/3')).toBeUndefined();
  });
});
