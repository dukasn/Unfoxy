import { formatDuration } from '@unfoxy/parser';
import type { DetectedStream, ExtensionMessage } from '@unfoxy/shared';

export interface MediaCardModel {
  title: string;
  thumbnailUrl?: string;
  durationText?: string;
  isLive?: boolean;
  badge: string;
  summary: string;
  sourceUrl: string;
  previewUrl?: string;
}

function hostnameOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ''; }
}

function sourceLabel(hostname: string): string {
  const host = hostname.toLowerCase();
  if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return 'YT';
  if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) return 'VIMEO';
  if (host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) return 'DAILYMOTION';
  return hostname.split('.')[0]?.toUpperCase() || 'VIDEO';
}

export function mediaCardFromStream(stream: DetectedStream): MediaCardModel {
  const host = hostnameOf(stream.url);
  const summary = [
    stream.variants.length > 1 ? `${stream.variants.length} qualities` : undefined,
    stream.audioRenditions.length > 0 ? 'Audio' : undefined,
    host || undefined,
  ].filter(Boolean).join(' • ');
  return {
    title: stream.title || stream.url,
    thumbnailUrl: stream.thumbnailUrl,
    durationText: formatDuration(stream.duration, stream.isLive),
    isLive: stream.isLive,
    badge: stream.protocol === 'direct' ? stream.format.toUpperCase() : stream.protocol.toUpperCase(),
    summary,
    sourceUrl: stream.url,
    previewUrl: stream.protocol === 'direct' ? stream.url : undefined,
  };
}

export function mediaCardFromExtraction(
  result: Extract<ExtensionMessage, { type: 'EXTRACT_PAGE_RESULT' }>,
  pageUrl: string,
  fallbackTitle = 'Video preview',
): MediaCardModel {
  const hostname = hostnameOf(pageUrl);
  const hostLabel = hostname.replace(/^www\./i, '');
  const formats = result.formats ?? [];
  const kinds = [
    formats.some((format) => format.hasVideo) ? 'Video' : undefined,
    formats.some((format) => format.hasAudio) ? 'Audio' : undefined,
  ].filter(Boolean);
  return {
    title: result.title || fallbackTitle,
    thumbnailUrl: result.thumbnailUrl,
    durationText: result.durationSeconds === undefined ? undefined : formatDuration(result.durationSeconds, false),
    badge: sourceLabel(hostname),
    summary: [
      `${formats.length} ${formats.length === 1 ? 'quality' : 'qualities'}`,
      ...kinds,
      hostLabel || undefined,
    ].filter(Boolean).join(' • '),
    sourceUrl: pageUrl,
    previewUrl: result.previewUrl,
  };
}

export function mediaCardFromExtractionActivity(
  activity: Extract<ExtensionMessage, { type: 'EXTRACTION_ACTIVITY' }>,
): MediaCardModel {
  const pageUrl = activity.pageUrl ?? '';
  const hostname = hostnameOf(pageUrl);
  const hostLabel = hostname.replace(/^www\./i, '');
  const formatCount = activity.formatCount;
  return {
    title: activity.title || (activity.downloading ? 'Downloading video' : 'Downloaded video'),
    thumbnailUrl: activity.thumbnailUrl,
    durationText: activity.durationSeconds === undefined ? undefined : formatDuration(activity.durationSeconds, false),
    badge: sourceLabel(hostname),
    summary: [
      formatCount && formatCount > 0 ? `${formatCount} ${formatCount === 1 ? 'quality' : 'qualities'}` : undefined,
      activity.output === 'mp3' ? 'Audio' : 'Video',
      hostLabel || undefined,
    ].filter(Boolean).join(' • '),
    sourceUrl: pageUrl,
  };
}
