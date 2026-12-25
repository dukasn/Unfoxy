import type { DetectedStream, MediaSegment, MediaVariant } from '@unfoxy/shared';

export interface QualityOption {
  label: string;
  value: string;
}

export interface QualityOptionsForOutput {
  options: QualityOption[];
  selectedUrl: string;
}

export function videoOutputLabel(stream: DetectedStream | undefined): string {
  return stream?.protocol === 'direct' ? stream.format.toUpperCase() : 'MP4';
}

export function usesDetectedStreamDownloader(
  stream: DetectedStream | undefined,
  output: 'mp4' | 'mp3',
): boolean {
  return Boolean(stream && output === 'mp4');
}

/** Return output-specific choices; audio extraction must never inherit video variants. */
export function qualityOptionsForOutput(
  stream: DetectedStream | undefined,
  output: 'mp4' | 'mp3',
): QualityOptionsForOutput {
  const options = output === 'mp4' && stream?.variants.length
    ? stream.variants.map((variant) => ({ label: variant.label, value: variant.url }))
    : [{ label: 'Best available', value: '' }];
  return {
    options,
    selectedUrl: options[0]?.value || stream?.url || '',
  };
}

function isAudioOnlyVariant(variant: MediaVariant): boolean {
  if (variant.resolution) return false;
  if (!variant.codecs) return false;
  return /^(mp4a|opus|vorbis|ac-3|ec-3|flac)/i.test(variant.codecs) && !/,/.test(variant.codecs);
}

/** Pick the smallest video variant URL so thumbnail hover previews load quickly. */
export function selectPreviewVariantUrl(variants: readonly MediaVariant[], fallbackUrl: string): string {
  if (variants.length === 0) return fallbackUrl;
  const videoVariants = variants.filter((variant) => !isAudioOnlyVariant(variant));
  const candidates = videoVariants.length > 0 ? [...videoVariants] : [...variants];
  candidates.sort((a, b) => {
    const bwA = a.bandwidth > 0 ? a.bandwidth : Number.MAX_SAFE_INTEGER;
    const bwB = b.bandwidth > 0 ? b.bandwidth : Number.MAX_SAFE_INTEGER;
    if (bwA !== bwB) return bwA - bwB;
    const hA = a.resolution?.height ?? Number.MAX_SAFE_INTEGER;
    const hB = b.resolution?.height ?? Number.MAX_SAFE_INTEGER;
    return hA - hB;
  });
  return candidates[0]?.url || fallbackUrl;
}

/** Pick 1-2 short segments from the start (or live edge) for a muted hover preview loop. */
export function selectPreviewSegments(
  segments: readonly MediaSegment[],
  isLive: boolean,
): MediaSegment[] {
  if (segments.length === 0) return [];
  if (isLive && segments.length > 2) {
    return segments.slice(-2);
  }
  const first = segments[0]!;
  if (segments.length > 1 && (first.duration <= 0 || first.duration < 5)) {
    return segments.slice(0, 2);
  }
  return [first];
}
