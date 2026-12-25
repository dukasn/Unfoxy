import type { MediaVariant, Resolution } from '@unfoxy/shared';

const QUALITY_DIR_RE =
  /\/(?:\d{3,4}p|\d{3,4}x\d{3,4}|4k|2k|uhd|fhd|hd|sd|ld|high|medium|low|auto)(?=\/)/gi;

const MEDIA_EXT_RE = /\.(?:m3u8|mpd|mp4|webm|m4v|mov|ogv)$/i;

const QUALITY_FILE_SUFFIX_RE =
  /(?:[_.-](?:video|audio|vp9|vp8|av1|h264|h265|hevc|\d{3,4}p|\d{3,4}x\d{3,4}|4k|2k|uhd|fhd|hd|sd|ld|\d+kbps|\d+kbit|\d+k|b\d+|w\d+|\d+_\d{4,8}))+(?=\.(?:m3u8|mpd|mp4|webm|m4v|mov|ogv)$)/gi;

const GENERIC_PLAYLIST_FILES = new Set([
  'master.m3u8',
  'index.m3u8',
  'playlist.m3u8',
  'stream.m3u8',
  'manifest.m3u8',
  'chunklist.m3u8',
  'manifest.mpd',
  'stream.mpd',
]);

const CODEC_QUAL_STRIP_RE = /(?:\.(?:webm|mp4|ogv|mov|m4v))?\.(?:vp9|vp8|av1|h264|hevc)\b/gi;

const STANDARD_WIDTHS: Record<number, number> = {
  2160: 3840,
  1440: 2560,
  1080: 1920,
  720: 1280,
  540: 960,
  480: 854,
  360: 640,
  240: 426,
  144: 256,
};

const IGNORED_QUERY_PARAMS = new Set([
  'quality',
  'res',
  'resolution',
  'bitrate',
  'playlisttype',
  'preferredvideocodec',
  'codec',
]);

function splitOriginPathQuery(rawUrl: string): {
  origin: string;
  pathname: string;
  query: string;
} {
  const withoutHash = rawUrl.split('#')[0] ?? rawUrl;
  const qIdx = withoutHash.indexOf('?');
  const base = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const query = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+)(\/.*)?$/.exec(base);
  if (!match) {
    return { origin: '', pathname: base, query };
  }
  return {
    origin: match[1] ?? '',
    pathname: match[2] ?? '/',
    query,
  };
}

/**
 * Produces a stable grouping key so sibling quality playlists (e.g.
 * `/videos/abc/1080p/stream.m3u8` and `/videos/abc/720p/stream.m3u8`, or
 * `/68330290/68330290_240p.m3u8` and `/68330290/68330290_720p.m3u8`)
 * consolidate into a single stream entry.
 */
export function deriveStreamGroupKey(rawUrl: string): string {
  const { origin, pathname, query } = splitOriginPathQuery(rawUrl);

  let normalizedPath = pathname.replace(QUALITY_DIR_RE, '');
  normalizedPath = normalizedPath.replace(QUALITY_FILE_SUFFIX_RE, '');
  normalizedPath = normalizedPath.replace(
    /\.(?:webm|mp4|m4v|mov|ogv)(?=\.(?:webm|mp4|m4v|mov|ogv)$)/i,
    '',
  );
  normalizedPath = normalizedPath.replace(CODEC_QUAL_STRIP_RE, '');

  const lastSlash = normalizedPath.lastIndexOf('/');
  const dir = lastSlash >= 0 ? normalizedPath.slice(0, lastSlash + 1) : '/';
  const filename = (lastSlash >= 0 ? normalizedPath.slice(lastSlash + 1) : normalizedPath).toLowerCase();

  if (GENERIC_PLAYLIST_FILES.has(filename) || /^chunklist/.test(filename)) {
    const ext = filename.endsWith('.mpd') ? '.mpd' : '.m3u8';
    normalizedPath = `${dir}*${ext}`;
  }

  const keptParams = query
    .split('&')
    .filter((pair) => {
      if (!pair) {
        return false;
      }
      const key = (pair.split('=')[0] ?? '').toLowerCase();
      return !IGNORED_QUERY_PARAMS.has(key);
    });

  const querySuffix = keptParams.length > 0 ? `?${keptParams.join('&')}` : '';
  return `${origin}${normalizedPath}${querySuffix}`;
}

/**
 * Formats a human-readable quality label such as `1080p • FHD` or `720p • HD`.
 */
export function formatQualityLabel(resolution?: Resolution, bandwidth?: number): string {
  if (resolution && resolution.height > 0) {
    const h = resolution.height;
    let tier = 'SD';
    if (h >= 2160) {
      tier = '4K';
    } else if (h >= 1440) {
      tier = 'QHD';
    } else if (h >= 1080) {
      tier = 'FHD';
    } else if (h >= 720) {
      tier = 'HD';
    }
    return `${h}p \u2022 ${tier}`;
  }

  if (bandwidth && bandwidth > 0) {
    return `${Math.round(bandwidth / 1000)} kbps`;
  }

  return 'Default';
}

/**
 * Infers a `MediaVariant` label, resolution, and sort weight from a playlist URL
 * when `#EXT-X-STREAM-INF` metadata is unavailable.
 */
export function inferVariantFromUrl(url: string): MediaVariant {
  const withoutQuery = (url.split('?')[0] ?? url).split('#')[0] ?? url;
  const wxhMatch = /(?:^|[/._-])(\d{3,4})x(\d{3,4})(?:[/._-]|$)/i.exec(withoutQuery);
  let resolution: Resolution | undefined;

  if (wxhMatch) {
    const width = Number(wxhMatch[1]);
    const height = Number(wxhMatch[2]);
    if (width > 0 && height > 0) {
      resolution = { width, height };
    }
  } else {
    const pMatch = /(?:^|[/._-])(\d{3,4})p(?:[/._-]|$)/i.exec(withoutQuery);
    if (pMatch) {
      const height = Number(pMatch[1]);
      if (height >= 144 && height <= 4320) {
        resolution = {
          width: STANDARD_WIDTHS[height] ?? Math.round((height * 16) / 9),
          height,
        };
      }
    } else if (/(?:^|[/._-])4k(?:[/._-]|$)/i.test(withoutQuery)) {
      resolution = { width: 3840, height: 2160 };
    }
  }

  const kbpsMatch =
    /(?:^|[/._-])(?:b)?(\d{3,7})(?:kbps|kbit|k)(?=\.(?:m3u8|mpd|mp4|webm|m4v|mov|ogv)$)/i.exec(
      withoutQuery,
    );
  const rawRate = kbpsMatch ? Number(kbpsMatch[1]) : 0;
  const estimatedBandwidth =
    rawRate > 0 ? (rawRate < 20_000 ? rawRate * 1000 : rawRate) : 0;

  const label = formatQualityLabel(resolution, estimatedBandwidth);

  return {
    id: `url-${label.toLowerCase().replace(/\s+/g, '-')}`,
    url,
    bandwidth: estimatedBandwidth,
    resolution,
    label,
  };
}

/**
 * Merges and deduplicates stream variants by URL, keeping richer metadata and
 * sorting highest resolution / bandwidth first.
 */
export function mergeVariants(
  existing: readonly MediaVariant[],
  incoming: readonly MediaVariant[],
): MediaVariant[] {
  const byUrl = new Map<string, MediaVariant>();

  for (const variant of [...existing, ...incoming]) {
    const prev = byUrl.get(variant.url);
    if (!prev) {
      byUrl.set(variant.url, variant);
      continue;
    }

    const preferIncoming =
      (variant.resolution && !prev.resolution) ||
      variant.bandwidth > prev.bandwidth ||
      (variant.codecs !== undefined && prev.codecs === undefined);

    if (preferIncoming) {
      byUrl.set(variant.url, {
        ...prev,
        ...variant,
        resolution: variant.resolution ?? prev.resolution,
        codecs: variant.codecs ?? prev.codecs,
        frameRate: variant.frameRate ?? prev.frameRate,
        audioGroupId: variant.audioGroupId ?? prev.audioGroupId,
      });
    }
  }

  return Array.from(byUrl.values()).sort((a, b) => {
    const heightDiff = (b.resolution?.height ?? 0) - (a.resolution?.height ?? 0);
    if (heightDiff !== 0) {
      return heightDiff;
    }
    return b.bandwidth - a.bandwidth;
  });
}

/**
 * Extracts a concise human-readable stream title from page title or manifest URL.
 */
export function extractStreamTitle(url: string, pageTitle?: string): string {
  const trimmedTitle = pageTitle?.trim();
  if (trimmedTitle) {
    return trimmedTitle;
  }

  const { pathname } = splitOriginPathQuery(url);
  const parts = pathname
    .replace(QUALITY_DIR_RE, '')
    .split('/')
    .filter((segment) => segment.length > 0);

  const file = parts[parts.length - 1] ?? '';
  const cleanedFile = file
    .replace(QUALITY_FILE_SUFFIX_RE, '')
    .replace(MEDIA_EXT_RE, '');

  if (
    cleanedFile &&
    !GENERIC_PLAYLIST_FILES.has(file.toLowerCase()) &&
    cleanedFile !== 'stream'
  ) {
    return cleanedFile;
  }

  const parent = parts[parts.length - 2];
  return parent || file || url;
}

/**
 * Formats seconds into `MM:SS` or `HH:MM:SS` (or `LIVE`).
 */
export function formatDuration(seconds?: number, isLive?: boolean): string {
  if (isLive) {
    return 'LIVE';
  }
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;

  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
