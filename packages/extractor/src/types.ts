import type { DownloadOutput, ExtractionFailureCode } from '@unfoxy/shared';

export type { ExtractionFailureCode } from '@unfoxy/shared';

/** Conversion is a separate muxer concern. */
export type OutputTarget = DownloadOutput;

export type ExtractionStage =
  | 'checking'
  | 'extracting'
  | 'downloading'
  | 'converting'
  | 'saving'
  | 'ready'
  | 'failed';

/** Stable capability summary used by the UI; provider internals remain private. */
export interface SiteSupport {
  providerId: string;
  label: string;
  outputs: OutputTarget[];
  requiresAuthentication: boolean;
  availability: 'available' | 'experimental' | 'unsupported';
}

export interface ExtractionRequest {
  pageUrl: string;
  output: OutputTarget;
  /** Optional title supplied by the active tab, used only as a filename hint. */
  pageTitle?: string;
  /** Ephemeral Netscape cookie jar supplied only after the user opts into page-session access. */
  browserCookieJar?: string;
  /** User agent of the browser hosting the extractor, used to match site request behavior. */
  browserUserAgent?: string;
}

export interface ExtractedFormat {
  id: string;
  label: string;
  container: 'mp4' | 'webm' | 'mkv' | 'mp3' | 'm4a' | 'unknown';
  hasVideo: boolean;
  hasAudio: boolean;
  width?: number;
  height?: number;
  bitrate?: number;
  /** Provider-owned opaque reference; never a credential or a display URL. */
  sourceRef: string;
}

export interface ExtractionResult {
  providerId: string;
  title: string;
  thumbnailUrl?: string;
  /** Ephemeral playable URL used only for an on-hover muted thumbnail preview. */
  previewUrl?: string;
  durationSeconds?: number;
  formats: ExtractedFormat[];
}

export interface ExtractedFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface ExtractionProgress {
  stage: ExtractionStage;
  percent?: number;
  message?: string;
}

export interface ExtractionError {
  code: ExtractionFailureCode;
  message: string;
  retryable: boolean;
}

/**
 * Runtime engines implement this boundary. The API intentionally avoids DOM,
 * browser.*, Node, and Python types so the contract can be used by a bundled
 * WASM runtime or a future native companion without changing the UI.
 */
export interface ExtractionEngine {
  readonly id: string;
  readonly availability: 'available' | 'experimental' | 'unavailable';
  supports(pageUrl: string): Promise<SiteSupport | undefined>;
  /** Return only formats suitable for the requested MP3, MP4, or source output. */
  extract(
    request: ExtractionRequest,
    onProgress?: (progress: ExtractionProgress) => void,
  ): Promise<ExtractionResult>;
  download(
    request: ExtractionRequest,
    formatRef: string,
    onProgress?: (progress: ExtractionProgress) => void,
  ): Promise<ExtractedFile>;
  /** Clear retained format metadata and any session-backed runtime state after release. */
  clearSession?(): Promise<void> | void;
  /** Stop the current extract/download operation while keeping the engine reusable. */
  cancel?(): void;
  /** Release retained format data and heavy runtime memory after a terminal download. */
  releaseRuntime?(): Promise<void> | void;
  terminate(): void;
}

export interface EngineRegistry {
  list(): readonly ExtractionEngine[];
  resolve(pageUrl: string): Promise<ExtractionEngine | undefined>;
}
