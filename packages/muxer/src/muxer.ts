import { FFmpeg } from '@ffmpeg/ffmpeg';
import type { MuxerEngine } from '@unfoxy/shared';
import type {
  FfmpegMuxerOptions,
  MediaMuxer,
  MuxInput,
  MuxProgressHandler,
  MuxResult,
  SegmentSource,
} from './types.js';

export function concatByteChunks(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const buffer = new ArrayBuffer(totalBytes);
  const merged = new Uint8Array(buffer);
  let offset = 0;

  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return merged;
}

/**
 * Lightweight zero-WASM muxer for single-track MPEG-TS or fragmented MP4 streams
 * where video and audio do not require remuxing across tracks.
 */
export class PassthroughMuxer implements MediaMuxer {
  readonly engine: MuxerEngine = 'passthrough';

  async muxSegments(input: MuxInput, onProgress?: MuxProgressHandler): Promise<MuxResult> {
    if (input.audioSegments && hasSegments(input.audioSegments)) {
      throw new Error(
        'PassthroughMuxer cannot interleave separate audio tracks; configure mp4box or ffmpeg-wasm.',
      );
    }

    onProgress?.(0);
    const chunks: Uint8Array[] = [];
    if (input.initVideo) {
      chunks.push(input.initVideo);
    }
    for await (const segment of iterateSegments(input.videoSegments)) {
      chunks.push(segment);
    }

    const byteLength = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const defaultMime = input.outputFormat === 'ts' ? 'video/mp2t' : 'video/mp4';
    const mimeType = input.mimeType ?? defaultMime;
    const blob = new Blob(chunks.map(writableBytes), { type: mimeType });

    onProgress?.(100);
    return {
      blob,
      mimeType,
      byteLength,
      engine: this.engine,
    };
  }
}

/**
 * Lossless WebAssembly remuxer powered by `@ffmpeg/ffmpeg` (`ffmpeg.wasm`).
 * Combines MPEG-TS or fragmented MP4 video and audio streams into a standard `.mp4`.
 */
export class FfmpegWasmMuxer implements MediaMuxer {
  readonly engine: MuxerEngine = 'ffmpeg-wasm';
  private ffmpeg: FFmpeg | null = null;
  private loadPromise: Promise<FFmpeg> | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: FfmpegMuxerOptions = {},
    private readonly createFFmpeg: () => FFmpeg = () => new FFmpeg(),
  ) {}

  private async ensureLoaded(): Promise<FFmpeg> {
    if (this.ffmpeg?.loaded) {
      return this.ffmpeg;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    const instance = this.createFFmpeg();
    this.loadPromise = instance
      .load({
        classWorkerURL: this.options.classWorkerURL,
        coreURL: this.options.coreURL,
        wasmURL: this.options.wasmURL,
      })
      .then(() => {
        this.ffmpeg = instance;
        return instance;
      })
      .catch((error: unknown) => {
        this.loadPromise = null;
        throw error;
      });

    return this.loadPromise;
  }

  muxSegments(input: MuxInput, onProgress?: MuxProgressHandler): Promise<MuxResult> {
    const operation = this.queue.then(
      () => this.muxSegmentsExclusive(input, onProgress),
      () => this.muxSegmentsExclusive(input, onProgress),
    );
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async muxSegmentsExclusive(input: MuxInput, onProgress?: MuxProgressHandler): Promise<MuxResult> {
    const ffmpeg = await this.ensureLoaded();

    const progressListener = ({ progress }: { progress: number }) => {
      const clamped = Math.max(0, Math.min(99, Math.round(progress * 100)));
      onProgress?.(clamped);
    };
    const ffmpegLogs: string[] = [];
    const logListener = ({ message }: { message: string }) => {
      ffmpegLogs.push(message);
      if (ffmpegLogs.length > 30) ffmpegLogs.shift();
    };
    ffmpeg.on('progress', progressListener);
    ffmpeg.on('log', logListener);

    const videoExt = input.videoContainer ?? (input.initVideo ? 'mp4' : 'ts');
    const audioExt = input.audioContainer ?? (input.initAudio ? 'mp4' : 'ts');
    const outputFile = 'output.mp4';
    const temporaryInputs: string[] = [];
    const videoChunks = prependChunk(input.initVideo, input.videoSegments);
    const hasAudio = Boolean(input.audioSegments && hasSegments(input.audioSegments));

    try {
      const videoInput = await writeConcatInput(ffmpeg, 'input-video', videoExt, videoChunks, temporaryInputs);
      const args = ['-i', videoInput.url];
      if (hasAudio && input.audioSegments) {
        const audioChunks = prependChunk(input.initAudio, input.audioSegments);
        const audioInput = await writeConcatInput(ffmpeg, 'input-audio', audioExt, audioChunks, temporaryInputs);
        args.push('-i', audioInput.url);
      }

      args.push('-c', 'copy', '-movflags', '+faststart', outputFile);

      onProgress?.(0);
      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0) {
        throw new Error(`ffmpeg.wasm muxing exited with status ${exitCode}`);
      }

      const rawOutput = await ffmpeg.readFile(outputFile);
      const outputBytes =
        typeof rawOutput === 'string'
          ? new TextEncoder().encode(rawOutput)
          : new Uint8Array(rawOutput);

      const mimeType = input.mimeType ?? 'video/mp4';
      const blob = new Blob([outputBytes], { type: mimeType });
      onProgress?.(100);

      return {
        blob,
        mimeType,
        byteLength: outputBytes.byteLength,
        engine: this.engine,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${reason}${ffmpegLogs.length ? `\n${ffmpegLogs.join('\n')}` : ''}`, { cause: error });
    } finally {
      ffmpeg.off('progress', progressListener);
      ffmpeg.off('log', logListener);
      await Promise.all(temporaryInputs.map((file) => ffmpeg.deleteFile(file).catch(() => {})));
      await ffmpeg.deleteFile(outputFile).catch(() => {});
    }
  }
}

async function writeConcatInput(
  ffmpeg: FFmpeg,
  baseName: string,
  extension: string,
  chunks: SegmentSource,
  temporaryInputs: string[],
): Promise<{ url: string; files: string[] }> {
  const files: string[] = [];
  let index = 0;
  for await (const chunk of iterateSegments(chunks)) {
    if (index >= 0x100000000) throw new Error(`${baseName} contains too many segments.`);
    const file = `${baseName}-${String(index).padStart(5, '0')}.${extension}`;
    await ffmpeg.writeFile(file, writableBytes(chunk));
    files.push(file);
    temporaryInputs.push(file);
    index += 1;
  }
  if (files.length === 0) throw new Error(`Cannot mux empty ${baseName} input.`);
  return {
    url: files.length === 1 ? files[0]! : `concat:${files.join('|')}`,
    files,
  };
}

function prependChunk(first: Uint8Array | undefined, source: SegmentSource): AsyncIterable<Uint8Array> {
  return (async function* () {
    if (first) yield first;
    yield* iterateSegments(source);
  })();
}

function hasSegments(source: SegmentSource): boolean {
  return !Array.isArray(source) || source.length > 0;
}

async function* iterateSegments(source: SegmentSource): AsyncGenerator<Uint8Array> {
  if (Array.isArray(source)) {
    yield* source as readonly Uint8Array[];
    return;
  }
  yield* source as AsyncIterable<Uint8Array>;
}

function writableBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return new Uint8Array(bytes);
}

/**
 * Creates a muxer instance behind the shared `MediaMuxer` contract.
 */
export function createMuxer(
  engine: MuxerEngine = 'passthrough',
  options?: FfmpegMuxerOptions,
): MediaMuxer {
  switch (engine) {
    case 'passthrough':
      return new PassthroughMuxer();
    case 'ffmpeg-wasm':
      return new FfmpegWasmMuxer(options);
    case 'mp4box':
      throw new Error(
        'Muxer engine "mp4box" adapter is not bundled yet; use "ffmpeg-wasm" or "passthrough".',
      );
  }
}
