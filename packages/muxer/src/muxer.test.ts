import { describe, expect, it, vi } from 'vitest';
import type { FFmpeg } from '@ffmpeg/ffmpeg';
import {
  FfmpegWasmMuxer,
  PassthroughMuxer,
  concatByteChunks,
  createMuxer,
} from './index.js';

describe('@unfoxy/muxer', () => {
  it('concatenates video init and media segments into a single Blob', async () => {
    const muxer = createMuxer('passthrough');
    expect(muxer).toBeInstanceOf(PassthroughMuxer);

    const result = await muxer.muxSegments({
      initVideo: new Uint8Array([0x00, 0x01]),
      videoSegments: [new Uint8Array([0x02, 0x03]), new Uint8Array([0x04])],
      outputFormat: 'mp4',
    });

    expect(result.engine).toBe('passthrough');
    expect(result.mimeType).toBe('video/mp4');
    expect(result.byteLength).toBe(5);
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(
      new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]),
    );
  });

  it('constructs FfmpegWasmMuxer through createMuxer factory', () => {
    const muxer = createMuxer('ffmpeg-wasm', {
      classWorkerURL: 'ffmpeg/worker.js',
      coreURL: 'ffmpeg/ffmpeg-core.js',
      wasmURL: 'ffmpeg/ffmpeg-core.wasm',
    });
    expect(muxer).toBeInstanceOf(FfmpegWasmMuxer);
    expect(muxer.engine).toBe('ffmpeg-wasm');
  });

  it('writes media chunks separately and lets FFmpeg concatenate the virtual files', async () => {
    let loaded = false;
    const writes: Array<{ path: string; bytes: Uint8Array }> = [];
    const fakeFfmpeg = {
      get loaded() { return loaded; },
      load: vi.fn(async () => { loaded = true; return true; }),
      on: vi.fn(),
      off: vi.fn(),
      writeFile: vi.fn(async (path: string, data: Uint8Array) => {
        writes.push({ path, bytes: new Uint8Array(data) });
      }),
      exec: vi.fn(async () => 0),
      readFile: vi.fn(async () => new Uint8Array([0, 1, 2, 3])),
      deleteFile: vi.fn(async () => undefined),
    };
    const muxer = new FfmpegWasmMuxer({}, () => fakeFfmpeg as unknown as FFmpeg);

    const result = await muxer.muxSegments({
      initVideo: new Uint8Array([1]),
      videoSegments: [new Uint8Array([2]), new Uint8Array([3])],
      initAudio: new Uint8Array([4]),
      audioSegments: [new Uint8Array([5]), new Uint8Array([6])],
      videoContainer: 'mp4',
      audioContainer: 'mp4',
      outputFormat: 'mp4',
    });

    expect(writes.map(({ path }) => path)).toEqual([
      'input-video-00000.mp4', 'input-video-00001.mp4', 'input-video-00002.mp4',
      'input-audio-00000.mp4', 'input-audio-00001.mp4', 'input-audio-00002.mp4',
    ]);
    expect(writes.map(({ bytes }) => Array.from(bytes))).toEqual([[1], [2], [3], [4], [5], [6]]);
    expect(fakeFfmpeg.exec).toHaveBeenCalledWith([
      '-i', 'concat:input-video-00000.mp4|input-video-00001.mp4|input-video-00002.mp4',
      '-i', 'concat:input-audio-00000.mp4|input-audio-00001.mp4|input-audio-00002.mp4',
      '-c', 'copy', '-movflags', '+faststart', 'output.mp4',
    ]);
    expect(result.mimeType).toBe('video/mp4');
    expect(result.byteLength).toBe(4);
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2, 3]));
    expect(fakeFfmpeg.deleteFile).toHaveBeenCalledTimes(7);
  });

  it('consumes async segment sources incrementally without requiring a caller-owned array', async () => {
    const writes: number[][] = [];
    const sequence: string[] = [];
    let loaded = false;
    const fakeFfmpeg = {
      get loaded() { return loaded; },
      load: vi.fn(async () => { loaded = true; return true; }), on: vi.fn(), off: vi.fn(),
      writeFile: vi.fn(async (_path: string, data: Uint8Array) => { writes.push(Array.from(data)); sequence.push('write'); }),
      exec: vi.fn(async () => { sequence.push('exec'); return 0; }),
      readFile: vi.fn(async () => new Uint8Array([1])),
      deleteFile: vi.fn(async () => undefined),
    };
    let yielded = 0;
    async function* segments() {
      yielded += 1;
      yield new Uint8Array([10]);
      yielded += 1;
      yield new Uint8Array([11]);
    }
    const muxer = new FfmpegWasmMuxer({}, () => fakeFfmpeg as unknown as FFmpeg);

    await muxer.muxSegments({ videoSegments: segments(), outputFormat: 'mp4' }, (percent) => {
      if (percent === 0) sequence.push('mux-progress');
    });

    expect(yielded).toBe(2);
    expect(writes).toEqual([[10], [11]]);
    expect(sequence).toEqual(['write', 'write', 'mux-progress', 'exec']);
    expect(fakeFfmpeg.exec).toHaveBeenCalledWith([
      '-i', 'concat:input-video-00000.ts|input-video-00001.ts',
      '-c', 'copy', '-movflags', '+faststart', 'output.mp4',
    ]);
  });

  it('serializes jobs that share FFmpeg virtual filenames and filesystem state', async () => {
    let loaded = false;
    let activeExecs = 0;
    let maxActiveExecs = 0;
    const files = new Map<string, number[]>();
    const fakeFfmpeg = {
      get loaded() { return loaded; },
      load: vi.fn(async () => { loaded = true; return true; }),
      on: vi.fn(), off: vi.fn(),
      writeFile: vi.fn(async (path: string, data: Uint8Array) => { files.set(path, Array.from(data)); }),
      exec: vi.fn(async () => {
        activeExecs += 1;
        maxActiveExecs = Math.max(maxActiveExecs, activeExecs);
        await new Promise((resolve) => setTimeout(resolve, 5));
        activeExecs -= 1;
        return 0;
      }),
      readFile: vi.fn(async () => new Uint8Array([0])),
      deleteFile: vi.fn(async (path: string) => { files.delete(path); return true; }),
    };
    const muxer = new FfmpegWasmMuxer({}, () => fakeFfmpeg as unknown as FFmpeg);

    await Promise.all([
      muxer.muxSegments({ videoSegments: [new Uint8Array([1])], outputFormat: 'mp4' }),
      muxer.muxSegments({ videoSegments: [new Uint8Array([2])], outputFormat: 'mp4' }),
    ]);

    expect(maxActiveExecs).toBe(1);
    expect(fakeFfmpeg.exec).toHaveBeenCalledTimes(2);
    expect(files.size).toBe(0);
  });

  it('concatByteChunks merges empty and non-empty buffers accurately', () => {
    const merged = concatByteChunks([new Uint8Array(), new Uint8Array([9, 8])]);
    expect(Array.from(merged)).toEqual([9, 8]);
  });
});
