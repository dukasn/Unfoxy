import type { UnfoxyPreferences } from './types.js';

export const EXTENSION_NAME = 'Unfoxy';

export const DEFAULT_MAX_CONCURRENT_SEGMENTS = 4;

export const MANIFEST_MIME_TYPES = [
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
  'application/dash+xml',
] as const;

export const MANIFEST_EXTENSIONS = ['.m3u8', '.mpd'] as const;

export const DIRECT_MEDIA_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'video/x-matroska',
] as const;

export const DIRECT_MEDIA_EXTENSIONS = ['.mp4', '.webm', '.m4v', '.mov', '.ogv'] as const;

export const MIN_DIRECT_MEDIA_BYTES = 150 * 1024;

export const STORAGE_KEYS = {
  DETECTED_STREAMS: 'unfoxy.detectedStreams',
  ACTIVE_JOBS: 'unfoxy.activeJobs',
  PREFERENCES: 'unfoxy.preferences',
} as const;

export const DEFAULT_UNFOXY_PREFERENCES: Readonly<UnfoxyPreferences> = {
  defaultOutput: 'mp4',
  preferredQualityCap: '1080',
  minDirectMediaKb: 150,
  enableBlobHook: true,
  showBadgeCount: true,
  promptSaveAs: true,
  preferredMuxer: 'ffmpeg-wasm',
  enableExperimentalExtractor: true,
  useSessionCookiesByDefault: false,
};
