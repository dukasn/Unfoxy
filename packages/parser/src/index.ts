import type { ManifestFormat, ParsedManifest } from '@unfoxy/shared';
import { parseDashManifest } from './dash.js';
import { parseHlsManifest } from './hls.js';

export {
  deriveStreamGroupKey,
  extractStreamTitle,
  formatDuration,
  formatQualityLabel,
  inferVariantFromUrl,
  mergeVariants,
} from './consolidation.js';
export { parseDashManifest } from './dash.js';
export { parseHlsManifest } from './hls.js';
export {
  couldStartWithManifest,
  shouldProbeResponseForManifest,
  sniffManifestFormat,
  type ManifestProbeInput,
} from './manifest-sniffer.js';
export {
  classifyMediaCandidate,
  isMediaFragmentUrl,
  type ClassifiedCandidate,
  type ResponseCandidate,
} from './stream-classifier.js';
export { resolveUrl } from './url.js';

/**
 * Parses either an HLS (`.m3u8`) or DASH (`.mpd`) manifest, auto-detecting
 * the format from content or URL when `formatHint` is omitted.
 */
export function parseManifest(
  content: string,
  baseUrl: string,
  formatHint?: ManifestFormat,
): ParsedManifest {
  const format =
    formatHint ??
    (content.trimStart().startsWith('<') || baseUrl.toLowerCase().includes('.mpd')
      ? 'mpd'
      : 'm3u8');

  return format === 'mpd'
    ? parseDashManifest(content, baseUrl)
    : parseHlsManifest(content, baseUrl);
}
