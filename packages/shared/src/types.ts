export type StreamProtocol = 'hls' | 'dash' | 'direct';

export type ManifestFormat = 'm3u8' | 'mpd' | 'mp4' | 'webm' | 'ogv' | 'mov';

export type StreamKind = 'master' | 'media' | 'mpd' | 'direct';

export type MuxerEngine = 'mp4box' | 'ffmpeg-wasm' | 'passthrough';

export type DownloadOutput = 'source' | 'mp4' | 'mp3';

export type QualityCap = 'best' | '1080' | '720' | '480';

export interface UnfoxyPreferences {
  defaultOutput: 'mp4' | 'mp3';
  preferredQualityCap: QualityCap;
  minDirectMediaKb: number;
  enableBlobHook: boolean;
  showBadgeCount: boolean;
  promptSaveAs: boolean;
  preferredMuxer: 'ffmpeg-wasm' | 'passthrough';
  enableExperimentalExtractor: boolean;
  useSessionCookiesByDefault: boolean;
}

export type ExtractionFailureCode =
  | 'unsupported-site'
  | 'authentication-required'
  | 'challenge-required'
  | 'drm-protected'
  | 'format-unavailable'
  | 'engine-unavailable'
  | 'network-error'
  | 'cancelled'
  | 'unknown';

export interface Resolution {
  width: number;
  height: number;
}

export interface MediaVariant {
  id: string;
  url: string;
  bandwidth: number;
  resolution?: Resolution;
  codecs?: string;
  frameRate?: number;
  audioGroupId?: string;
  label: string;
}

export interface AudioRendition {
  groupId: string;
  name: string;
  language?: string;
  url: string;
  isDefault: boolean;
  codecs?: string;
}

export interface ByteRange {
  length: number;
  offset: number;
}

export interface MediaSegment {
  index: number;
  url: string;
  duration: number;
  byteRange?: ByteRange;
  initSegmentUrl?: string;
  initSegmentByteRange?: ByteRange;
}

export interface ParsedManifest {
  protocol: StreamProtocol;
  kind: StreamKind;
  baseUrl: string;
  isLive: boolean;
  totalDuration: number;
  variants: MediaVariant[];
  audioRenditions: AudioRendition[];
  segments: MediaSegment[];
}

export interface DetectedStream {
  id: string;
  tabId: number;
  groupKey: string;
  url: string;
  masterUrl?: string;
  pageUrl: string;
  pageTitle: string;
  title: string;
  thumbnailUrl?: string;
  protocol: StreamProtocol;
  format: ManifestFormat;
  kind: StreamKind;
  duration?: number;
  isLive?: boolean;
  variants: MediaVariant[];
  audioRenditions: AudioRendition[];
  detectedAt: number;
  lastSeenAt: number;
  mimeType?: string;
  contentLength?: number;
}

export type DownloadPhase =
  | 'queued'
  | 'fetching'
  | 'muxing'
  | 'saving'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DownloadProgress {
  jobId: string;
  streamId: string;
  phase: DownloadPhase;
  completedSegments: number;
  totalSegments: number;
  bytesLoaded: number;
  percent: number;
  error?: string;
}

export type ExtensionMessage =
  | { type: 'GET_STREAMS'; tabId: number }
  | { type: 'POPUP_OPEN'; tabId: number }
  | { type: 'POPUP_CLOSED'; tabId: number }
  | { type: 'GET_PAGE_PREVIEW'; tabId: number }
  | { type: 'GET_EXTRACTION_ACTIVITY'; tabId: number }
  | { type: 'EXTRACTION_READY_SEEN'; tabId: number }
  | {
      type: 'EXTRACTION_ACTIVITY';
      tabId: number;
      downloading: boolean;
      completed?: boolean;
      requestId?: string;
      pageUrl?: string;
      title?: string;
      thumbnailUrl?: string;
      durationSeconds?: number;
      output?: 'mp4' | 'mp3';
      formatCount?: number;
      percent?: number;
    }
  | { type: 'PAGE_PREVIEW'; tabId: number; pageTitle: string; thumbnailUrl?: string }
  | { type: 'STREAMS_LIST'; tabId: number; streams: DetectedStream[]; activeDownloads?: DownloadProgress[] }
  | { type: 'CLEAR_TAB_STREAMS'; tabId: number }
  | { type: 'CLEAR_ALL_STREAMS' }
  | { type: 'PREFERENCES_UPDATED'; preferences: UnfoxyPreferences }
  | {
      type: 'START_DOWNLOAD';
      streamId: string;
      variantId?: string;
      variantUrl?: string;
      audioGroupId?: string;
      filename?: string;
    }
  | { type: 'CANCEL_DOWNLOAD'; jobId: string }
  | {
      type: 'EXTRACT_PAGE';
      requestId: string;
      tabId?: number;
      output: 'mp4' | 'mp3';
      useBrowserCookies?: boolean;
    }
  | { type: 'RELEASE_EXTRACTION'; requestId: string; reason?: 'selection-changed' | 'popup-closed' }
  | { type: 'CANCEL_EXTRACTION'; requestId: string }
  | { type: 'PREVIEW_START'; requestId: string; tabId: number }
  | { type: 'PREVIEW_STOP'; requestId: string; tabId: number }
  | { type: 'GET_STREAM_PREVIEW'; streamId: string }
  | { type: 'REGISTER_BLOB_MANIFEST'; blobUrl: string; rawText: string; pageUrl: string }
  | {
      type: 'EXTRACT_PAGE_RESULT';
      requestId: string;
      ok: boolean;
      title?: string;
      providerId?: string;
      thumbnailUrl?: string;
      previewUrl?: string;
      durationSeconds?: number;
      formats?: Array<{
        id: string;
        sourceRef: string;
        label: string;
        hasVideo: boolean;
        hasAudio: boolean;
        height?: number;
      }>;
      errorCode?: ExtractionFailureCode;
      errorRetryable?: boolean;
      error?: string;
    }
  | {
      type: 'DOWNLOAD_EXTRACTED';
      requestId: string;
      tabId?: number;
      output: 'mp4' | 'mp3';
      sourceRef: string;
    }
  | {
      type: 'DOWNLOAD_EXTRACTED_RESULT';
      requestId: string;
      ok: boolean;
      errorCode?: ExtractionFailureCode;
      errorRetryable?: boolean;
      error?: string;
    }
  | {
      type: 'EXTRACTION_PROGRESS';
      requestId: string;
      stage: string;
      percent?: number;
      message?: string;
    }
  | { type: 'DOWNLOAD_PROGRESS'; progress: DownloadProgress }
  | {
      type: 'PROCESS_MEDIA';
      jobId: string;
      engine: MuxerEngine;
      filename: string;
      videoSegmentUrls: string[];
      audioSegmentUrls?: string[];
      initVideoUrl?: string;
      initAudioUrl?: string;
    }
  | {
      type: 'PROCESS_MEDIA_RESULT';
      jobId: string;
      ok: boolean;
      byteLength?: number;
      error?: string;
    }
  | { type: 'PING' };
