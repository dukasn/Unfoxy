import { describe, expect, it } from 'vitest';
import {
  deriveStreamGroupKey,
  extractStreamTitle,
  formatDuration,
  inferVariantFromUrl,
  mergeVariants,
} from './index.js';

describe('stream consolidation helpers', () => {
  it('groups quality-suffixed and quality-folder playlists under one key', () => {
    const key240 = deriveStreamGroupKey(
      'https://media-hls.growcdnssedge.com/b-hls-29/68330290/68330290_240p.m3u8?playlistType=standard&preferredVideoCodec=h264',
    );
    const key720 = deriveStreamGroupKey(
      'https://media-hls.growcdnssedge.com/b-hls-29/68330290/68330290_720p.m3u8?playlistType=standard&preferredVideoCodec=h264',
    );
    expect(key240).toBe(key720);

    const folder1080 = deriveStreamGroupKey(
      'https://fastestplay.icu/storage/videos/4lymrmihhg4g/1080p/stream.m3u8',
    );
    const folder720 = deriveStreamGroupKey(
      'https://fastestplay.icu/storage/videos/4lymrmihhg4g/720p/stream.m3u8',
    );
    const folderMaster = deriveStreamGroupKey(
      'https://fastestplay.icu/storage/videos/4lymrmihhg4g/master.m3u8',
    );
    expect(folder1080).toBe(folder720);
    expect(folder1080).toBe(folderMaster);
  });

  it('keeps distinct videos on the same CDN separate', () => {
    const videoA = deriveStreamGroupKey(
      'https://media-hls.growcdnssedge.com/b-hls-29/68330290/68330290_240p.m3u8',
    );
    const videoB = deriveStreamGroupKey(
      'https://media-hls.growcdnssedge.com/b-hls-05/79182041/79182041_240p.m3u8',
    );
    expect(videoA).not.toBe(videoB);
  });

  it('infers resolution labels and sorts merged variants highest-first', () => {
    const v240 = inferVariantFromUrl(
      'https://media-hls.growcdnssedge.com/b-hls-29/68330290/68330290_240p.m3u8',
    );
    const v1080 = inferVariantFromUrl(
      'https://fastestplay.icu/storage/videos/4lymrmihhg4g/1080p/stream.m3u8',
    );

    expect(v240.label).toBe('240p \u2022 SD');
    expect(v1080.label).toBe('1080p \u2022 FHD');

    const kbit = inferVariantFromUrl('https://cdn.example.com/hls/500kbit.m3u8');
    expect(kbit.label).toBe('500 kbps');
    expect(kbit.bandwidth).toBe(500_000);

    const merged = mergeVariants([v240], [v1080, { ...v240, bandwidth: 450_000 }]);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.label).toBe('1080p \u2022 FHD');
    expect(merged[1]?.bandwidth).toBe(450_000);
  });

  it('groups Wikimedia Commons transcoded video URLs and extracts resolution', () => {
    const w480 =
      'https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ab/Creature.webm/Creature.webm.480p.vp9.webm';
    const w720 =
      'https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ab/Creature.webm/Creature.webm.720p.vp9.webm';
    expect(deriveStreamGroupKey(w480)).toBe(deriveStreamGroupKey(w720));
    expect(inferVariantFromUrl(w720).label).toBe('720p \u2022 HD');
  });

  it('extracts readable titles and formats durations', () => {
    expect(
      extractStreamTitle('https://fastestplay.icu/storage/videos/4lymrmihhg4g/1080p/stream.m3u8'),
    ).toBe('4lymrmihhg4g');
    expect(formatDuration(125)).toBe('2:05');
    expect(formatDuration(3665)).toBe('1:01:05');
    expect(formatDuration(0, true)).toBe('LIVE');
  });
});
