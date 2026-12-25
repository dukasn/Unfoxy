import type { MuxerEngine } from '@unfoxy/shared';

export interface MuxInput {
  /** Segment sources may be async iterables to avoid retaining fetched media in the caller. */
  videoSegments: SegmentSource;
  audioSegments?: SegmentSource;
  initVideo?: Uint8Array;
  initAudio?: Uint8Array;
  videoContainer?: 'ts' | 'mp4';
  audioContainer?: 'ts' | 'mp4';
  outputFormat?: 'mp4' | 'ts';
  mimeType?: string;
}

export type SegmentSource = readonly Uint8Array[] | AsyncIterable<Uint8Array>;

export interface MuxResult {
  blob: Blob;
  mimeType: string;
  byteLength: number;
  engine: MuxerEngine;
}

export interface FfmpegMuxerOptions {
  classWorkerURL?: string;
  coreURL?: string;
  wasmURL?: string;
}

export type MuxProgressHandler = (progress: number) => void;

export interface MediaMuxer {
  readonly engine: MuxerEngine;
  muxSegments(input: MuxInput, onProgress?: MuxProgressHandler): Promise<MuxResult>;
}
