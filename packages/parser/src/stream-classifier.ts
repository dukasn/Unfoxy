import {
  DIRECT_MEDIA_EXTENSIONS,
  DIRECT_MEDIA_MIME_TYPES,
  MANIFEST_EXTENSIONS,
  MANIFEST_MIME_TYPES,
  type ManifestFormat,
  type StreamProtocol,
} from '@unfoxy/shared';

export interface ResponseCandidate {
  url: string;
  mimeType?: string;
  knownSegmentUrls?: ReadonlySet<string>;
}

export type ClassifiedCandidate =
  | { kind: 'manifest'; protocol: StreamProtocol; format: ManifestFormat }
  | { kind: 'direct'; format: ManifestFormat }
  | { kind: 'ignore'; reason: 'known-segment' | 'fragment-url' | 'unsupported' };

const FRAGMENT_EXTENSIONS = [
  '.m4s',
  '.m4f',
  '.cmfv',
  '.cmfa',
  '.cmft',
  '.ts',
  '.m2ts',
] as const;

const FRAGMENT_FILENAME_RE =
  /\/(?:seg|segment|chunk|frag|fragment)[-_]?\d+(?:[-_][a-z0-9]+)*(?:\.[a-z0-9]+)?$/i;

const INIT_SEGMENT_RE =
  /\/init(?:[-_.][a-z0-9]+)*\.(?:mp4|m4s|m4f|cmfv|cmfa)$/i;

const QUERY_RANGE_RE = /(?:^|[?&])range=\d+-\d+(?:&|$)/i;

const DIRECT_MIME_FORMAT_MAP: Record<string, ManifestFormat> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/x-matroska': 'webm',
};

function extractPathname(url: string): string {
  const withoutHash = url.split('#')[0] ?? url;
  const base = withoutHash.split('?')[0] ?? withoutHash;
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+(\/.*)?$/.exec(base);
  if (match) {
    return (match[1] ?? '/').toLowerCase();
  }
  return base.toLowerCase();
}

function normalizeMime(mimeType?: string): string | undefined {
  const normalized = mimeType?.split(';')[0]?.trim().toLowerCase();
  return normalized || undefined;
}

/**
 * Returns `true` when the URL unmistakably identifies a fragmented MSE/HLS/DASH
 * media chunk or initialization segment rather than a standalone playable file.
 */
export function isMediaFragmentUrl(url: string): boolean {
  const pathname = extractPathname(url);
  if (FRAGMENT_EXTENSIONS.some((ext) => pathname.endsWith(ext))) {
    return true;
  }
  if (FRAGMENT_FILENAME_RE.test(pathname) || INIT_SEGMENT_RE.test(pathname)) {
    return true;
  }
  return QUERY_RANGE_RE.test(url);
}

/**
 * Classifies an HTTP response into a manifest, standalone direct media stream,
 * or an ignored segment/non-media resource.
 */
export function classifyMediaCandidate(input: ResponseCandidate): ClassifiedCandidate {
  if (input.knownSegmentUrls?.has(input.url)) {
    return { kind: 'ignore', reason: 'known-segment' };
  }

  const pathname = extractPathname(input.url);
  for (const ext of MANIFEST_EXTENSIONS) {
    if (pathname.endsWith(ext)) {
      const format: ManifestFormat = ext === '.mpd' ? 'mpd' : 'm3u8';
      return { kind: 'manifest', protocol: format === 'mpd' ? 'dash' : 'hls', format };
    }
  }

  const normalizedMime = normalizeMime(input.mimeType);
  if (
    normalizedMime &&
    MANIFEST_MIME_TYPES.includes(normalizedMime as (typeof MANIFEST_MIME_TYPES)[number])
  ) {
    const format: ManifestFormat = normalizedMime === 'application/dash+xml' ? 'mpd' : 'm3u8';
    return { kind: 'manifest', protocol: format === 'mpd' ? 'dash' : 'hls', format };
  }

  if (isMediaFragmentUrl(input.url)) {
    return { kind: 'ignore', reason: 'fragment-url' };
  }

  for (const ext of DIRECT_MEDIA_EXTENSIONS) {
    if (pathname.endsWith(ext)) {
      const format = ext.slice(1) as ManifestFormat;
      return { kind: 'direct', format };
    }
  }

  if (
    normalizedMime &&
    DIRECT_MEDIA_MIME_TYPES.includes(normalizedMime as (typeof DIRECT_MEDIA_MIME_TYPES)[number])
  ) {
    return { kind: 'direct', format: DIRECT_MIME_FORMAT_MAP[normalizedMime] ?? 'mp4' };
  }

  return { kind: 'ignore', reason: 'unsupported' };
}
