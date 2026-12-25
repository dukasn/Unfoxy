import type {
  AudioRendition,
  ByteRange,
  MediaSegment,
  MediaVariant,
  ParsedManifest,
  Resolution,
} from '@unfoxy/shared';
import { formatQualityLabel } from './consolidation.js';
import { resolveUrl } from './url.js';

/**
 * Parses an HLS attribute list like `BANDWIDTH=1280000,RESOLUTION=1280x720,CODECS="avc1.4d401f"`.
 */
function parseAttributeList(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let index = 0;

  while (index < raw.length) {
    while (index < raw.length && (raw[index] === ',' || raw[index] === ' ')) {
      index++;
    }
    const eqIndex = raw.indexOf('=', index);
    if (eqIndex < 0) {
      break;
    }

    const key = raw.slice(index, eqIndex).trim().toUpperCase();
    index = eqIndex + 1;

    if (raw[index] === '"') {
      index++;
      const endQuote = raw.indexOf('"', index);
      const valueEnd = endQuote >= 0 ? endQuote : raw.length;
      attrs[key] = raw.slice(index, valueEnd);
      index = valueEnd + 1;
    } else {
      const commaIndex = raw.indexOf(',', index);
      const valueEnd = commaIndex >= 0 ? commaIndex : raw.length;
      attrs[key] = raw.slice(index, valueEnd).trim();
      index = valueEnd;
    }
  }

  return attrs;
}

function parseResolution(value: string | undefined): Resolution | undefined {
  if (!value) {
    return undefined;
  }
  const match = /^(\d+)x(\d+)$/.exec(value.trim());
  if (!match) {
    return undefined;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return undefined;
  }
  return { width, height };
}

function parseByteRange(value: string, previousEnd?: number): ByteRange | undefined {
  const [lengthStr, offsetStr] = value.split('@');
  if (!lengthStr) {
    return undefined;
  }
  const length = Number(lengthStr);
  if (!Number.isFinite(length) || length <= 0) {
    return undefined;
  }
  const offset = offsetStr !== undefined ? Number(offsetStr) : previousEnd;
  if (offset === undefined) return undefined;
  if (!Number.isFinite(offset) || offset < 0) {
    return undefined;
  }
  return { length, offset };
}

function formatVariantLabel(bandwidth: number, resolution?: Resolution): string {
  return formatQualityLabel(resolution, bandwidth);
}

/**
 * Parses an HLS (`.m3u8`) master or media playlist.
 */
export function parseHlsManifest(content: string, baseUrl: string): ParsedManifest {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const variants: MediaVariant[] = [];
  const audioRenditions: AudioRendition[] = [];
  const segments: MediaSegment[] = [];

  let isMaster = false;
  let hasEndList = false;
  let pendingDuration: number | null = null;
  let pendingByteRangeValue: string | undefined;
  let previousSegmentRange: { url: string; end: number } | undefined;
  let currentInitUrl: string | undefined;
  let currentInitByteRange: ByteRange | undefined;
  let previousInitRange: { url: string; end: number } | undefined;
  let pendingStreamAttrs: Record<string, string> | null = null;
  let totalDuration = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMaster = true;
      pendingStreamAttrs = parseAttributeList(line.slice('#EXT-X-STREAM-INF:'.length));
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:')) {
      isMaster = true;
      const attrs = parseAttributeList(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs.TYPE === 'AUDIO' && attrs.URI) {
        audioRenditions.push({
          groupId: attrs['GROUP-ID'] ?? 'default',
          name: attrs.NAME ?? attrs.LANGUAGE ?? 'Audio',
          language: attrs.LANGUAGE,
          url: resolveUrl(baseUrl, attrs.URI),
          isDefault: attrs.DEFAULT === 'YES',
          codecs: attrs.CODECS,
        });
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        currentInitUrl = resolveUrl(baseUrl, attrs.URI);
        currentInitByteRange = attrs.BYTERANGE
          ? parseByteRange(
              attrs.BYTERANGE,
              previousInitRange?.url === currentInitUrl ? previousInitRange.end : undefined,
            )
          : undefined;
        previousInitRange = currentInitByteRange
          ? { url: currentInitUrl, end: currentInitByteRange.offset + currentInitByteRange.length }
          : undefined;
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const rawDuration = line.slice('#EXTINF:'.length).split(',')[0] ?? '0';
      const parsed = Number.parseFloat(rawDuration);
      pendingDuration = Number.isFinite(parsed) ? parsed : 0;
      continue;
    }

    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingByteRangeValue = line.slice('#EXT-X-BYTERANGE:'.length);
      continue;
    }

    if (line === '#EXT-X-ENDLIST') {
      hasEndList = true;
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    const resolvedUrl = resolveUrl(baseUrl, line);

    if (pendingStreamAttrs) {
      const bandwidth = Number(pendingStreamAttrs.BANDWIDTH ?? 0) || 0;
      const resolution = parseResolution(pendingStreamAttrs.RESOLUTION);
      const frameRateRaw = pendingStreamAttrs['FRAME-RATE'];
      const frameRate = frameRateRaw !== undefined ? Number(frameRateRaw) : undefined;
      variants.push({
        id: `hls-${variants.length}`,
        url: resolvedUrl,
        bandwidth,
        resolution,
        codecs: pendingStreamAttrs.CODECS,
        frameRate: frameRate !== undefined && Number.isFinite(frameRate) ? frameRate : undefined,
        audioGroupId: pendingStreamAttrs.AUDIO,
        label: formatVariantLabel(bandwidth, resolution),
      });
      pendingStreamAttrs = null;
      continue;
    }

    if (pendingDuration !== null) {
      const byteRange = pendingByteRangeValue
        ? parseByteRange(
            pendingByteRangeValue,
            previousSegmentRange?.url === resolvedUrl ? previousSegmentRange.end : undefined,
          )
        : undefined;
      segments.push({
        index: segments.length,
        url: resolvedUrl,
        duration: pendingDuration,
        byteRange,
        initSegmentUrl: currentInitUrl,
        initSegmentByteRange: currentInitByteRange,
      });
      previousSegmentRange = byteRange
        ? { url: resolvedUrl, end: byteRange.offset + byteRange.length }
        : undefined;
      totalDuration += pendingDuration;
      pendingDuration = null;
      pendingByteRangeValue = undefined;
    }
  }

  variants.sort((a, b) => b.bandwidth - a.bandwidth);

  return {
    protocol: 'hls',
    kind: isMaster ? 'master' : 'media',
    baseUrl,
    isLive: !isMaster && !hasEndList && segments.length > 0,
    totalDuration,
    variants,
    audioRenditions,
    segments,
  };
}
