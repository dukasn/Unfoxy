import type { ManifestFormat } from '@unfoxy/shared';
import { isMediaFragmentUrl } from './stream-classifier.js';

export interface ManifestProbeInput {
  url: string;
  mimeType?: string;
  contentLength?: number;
  requestType?: string;
}

const MAX_SNIFFABLE_MANIFEST_BYTES = 2 * 1024 * 1024;

const AMBIGUOUS_MANIFEST_MIMES = new Set([
  'text/plain',
  'application/octet-stream',
  'binary/octet-stream',
  'application/xml',
  'text/xml',
]);

const PLAYLIST_URL_HINT_RE =
  /(?:hls|dash|m3u8|mpd|manifest|master|playlist|chunklist|media_?\d*)/i;

const SKIP_EXTENSION_RE =
  /\.(?:js|mjs|css|json|html|htm|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|wasm|vtt|srt)(?:$|[?#])/i;

/**
 * Detects an HLS or DASH manifest purely from response text, independent of
 * file extension or `Content-Type` header.
 */
export function sniffManifestFormat(rawText: string): ManifestFormat | null {
  const normalized = rawText.replace(/^\uFEFF/, '').trimStart();
  if (!normalized) {
    return null;
  }

  if (
    normalized.startsWith('#EXTM3U') &&
    (normalized.includes('#EXT-X-') || normalized.includes('#EXTINF:'))
  ) {
    return 'm3u8';
  }

  if (
    (normalized.startsWith('<MPD') || normalized.startsWith('<?xml')) &&
    /<MPD[\s>]/i.test(normalized)
  ) {
    return 'mpd';
  }

  return null;
}

/**
 * Quick pre-check for streaming response sniffing: returns `true` if the first
 * chunk could plausibly begin an `#EXTM3U` or `<MPD` manifest.
 */
export function couldStartWithManifest(chunkText: string): boolean {
  const trimmed = chunkText.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) {
    return false;
  }
  return trimmed.startsWith('#EXTM3U') || trimmed.startsWith('<MPD') || trimmed.startsWith('<?xml');
}

/**
 * Gate deciding whether an unclassified HTTP response should be inspected via
 * `StreamFilter` for masked HLS/DASH manifests.
 */
export function shouldProbeResponseForManifest(input: ManifestProbeInput): boolean {
  if (input.contentLength !== undefined && (input.contentLength <= 0 || input.contentLength > MAX_SNIFFABLE_MANIFEST_BYTES)) {
    return false;
  }
  if (isMediaFragmentUrl(input.url) || SKIP_EXTENSION_RE.test(input.url)) {
    return false;
  }

  const normalizedMime = input.mimeType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    normalizedMime &&
    !AMBIGUOUS_MANIFEST_MIMES.has(normalizedMime)
  ) {
    return false;
  }

  if (input.requestType === 'image' || input.requestType === 'stylesheet' || input.requestType === 'script' || input.requestType === 'font') {
    return false;
  }

  return PLAYLIST_URL_HINT_RE.test(input.url);
}
