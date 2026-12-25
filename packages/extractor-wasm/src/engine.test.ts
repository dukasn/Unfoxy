import { afterEach, describe, expect, it, vi } from 'vitest';
import type { YtDlp, YtDlpOptions } from '@project516/yt-dlp-wasm';
import {
  buildDownloadOptions,
  formatLabel,
  formatsForOutput,
  normalizeFormats,
  YtDlpWasmEngine,
} from './engine.js';

afterEach(() => vi.unstubAllGlobals());

describe('yt-dlp format selection', () => {
  it('keeps MP4 choices video-only and prefers muxed MP4 when qualities overlap', () => {
    const formats = formatsForOutput([
      { format_id: 'audio-128', ext: 'm4a', abr: 128, vcodec: 'none', acodec: 'mp4a' },
      { format_id: 'video-720', ext: 'mp4', height: 720, tbr: 900, vcodec: 'avc1', acodec: 'none' },
      { format_id: 'muxed-720', ext: 'mp4', height: 720, tbr: 1100, vcodec: 'avc1', acodec: 'mp4a' },
      { format_id: 'video-1080', ext: 'webm', height: 1080, tbr: 1800, vcodec: 'vp9', acodec: 'none' },
    ], 'mp4');

    expect(formats.map(({ format_id }) => format_id)).toEqual(['video-1080', 'muxed-720']);
    expect(formats.some((format) => format.format_id === 'audio-128')).toBe(false);
  });

  it('offers audio-only MP3 sources and deduplicates by resulting encoder bitrate', () => {
    const formats = formatsForOutput([
      { format_id: 'muxed-audio-192', ext: 'mp4', abr: 192, vcodec: 'avc1', acodec: 'mp4a' },
      { format_id: 'audio-129', ext: 'webm', abr: 129, vcodec: 'none', acodec: 'opus' },
      { format_id: 'audio-150', ext: 'm4a', abr: 150, vcodec: 'none', acodec: 'mp4a' },
      { format_id: 'audio-320', ext: 'm4a', abr: 320, vcodec: 'none', acodec: 'mp4a' },
    ], 'mp3');

    expect(formats.map(({ format_id }) => format_id)).toEqual(['audio-320', 'audio-150']);
    expect(formatLabel(formats[1]!, false, true, 'mp3'))
      .toBe('Audio · 150 kbps · M4A input · MP3 160 kbps');
  });

  it('merges audio for separate video sources and transcodes non-MP4 containers', () => {
    expect(buildDownloadOptions('mp4', {
      id: 'video-720', hasVideo: true, hasAudio: false, ext: 'webm',
    })).toMatchObject({
      format: 'video-720+bestaudio[ext=m4a]/video-720+bestaudio/best[ext=mp4]',
      merge_output_format: 'mp4',
      recodevideo: 'mp4',
    });
  });

  it('normalizes a single direct MP4 result and preserves direct download selection', () => {
    const [format] = normalizeFormats({ ext: 'mp4', url: 'https://cdn.example.test/video.mp4?token=ok' });
    expect(format).toMatchObject({ ext: 'mp4', format_id: 'best', direct: true });
    expect(buildDownloadOptions('mp4', {
      id: format!.format_id!, hasVideo: true, hasAudio: true, ext: format!.ext, direct: true,
    })).toMatchObject({ format: 'best', merge_output_format: 'mp4' });
  });
});

describe('YtDlpWasmEngine runtime integration', () => {
  it('reuses cookie-free page metadata when switching between MP4 and MP3 inspections', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ wheel: 'https://assets.example.test/yt-dlp.whl' }),
    })));
    const runtime = {
      extractInfo: vi.fn().mockResolvedValue({
        title: 'Cached selection fixture',
        formats: [
          { format_id: 'video-720', ext: 'mp4', height: 720, vcodec: 'avc1', acodec: 'none' },
          { format_id: 'audio-128', ext: 'm4a', abr: 128, vcodec: 'none', acodec: 'mp4a' },
        ],
      }),
      download: vi.fn(),
      terminate: vi.fn(),
    } as unknown as YtDlp;
    const runtimeFactory = vi.fn().mockResolvedValue(runtime);
    const engine = new YtDlpWasmEngine({
      pyodideIndexURL: 'https://assets.example.test/pyodide/',
      ffmpegCoreURL: 'https://assets.example.test/ffmpeg/',
      wheelManifestURL: 'https://assets.example.test/wheel.json',
    }, runtimeFactory);
    const pageUrl = 'https://video.example.test/watch/cached';

    const video = await engine.extract({ pageUrl, output: 'mp4', browserUserAgent: 'Firefox fixture' });
    engine.clearSession();
    const audio = await engine.extract({ pageUrl, output: 'mp3', browserUserAgent: 'Firefox fixture' });

    expect(video.formats.map(({ id }) => id)).toContain('video-720');
    expect(audio.formats.map(({ id }) => id)).toContain('audio-128');
    expect(runtime.extractInfo).toHaveBeenCalledOnce();
    expect(audio.title).toBe('Cached selection fixture');
  });

  it.each([
    {
      output: 'mp4' as const,
      formatId: 'video-1080',
      cookies: '# Netscape HTTP Cookie File\n.example.test\tTRUE\t/\tTRUE\t0\tsession\tok',
      expectedOptions: {
        format: 'video-1080+bestaudio[ext=m4a]/video-1080+bestaudio/best[ext=mp4]',
        no_warnings: false,
        merge_output_format: 'mp4',
      },
    },
    {
      output: 'mp3' as const,
      formatId: 'audio-128',
      cookies: undefined,
      expectedOptions: {
        format: 'audio-128',
        no_warnings: false,
        postprocessors: [{ key: 'FFmpegExtractAudio', preferredcodec: 'mp3', preferredquality: '128' }],
      },
    },
  ])('inspects, retains the selected reference, and downloads $output', async ({ output, formatId, cookies, expectedOptions }) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ wheel: 'https://assets.example.test/yt-dlp.whl' }),
    })));

    const info = {
      title: 'Fixture video',
      thumbnail: 'https://assets.example.test/thumb.jpg',
      formats: [
        { format_id: 'video-1080', ext: 'mp4', height: 1080, vcodec: 'avc1', acodec: 'none', url: 'https://cdn.example.test/video.mp4' },
        { format_id: 'audio-128', ext: 'm4a', abr: 128, vcodec: 'none', acodec: 'mp4a', url: 'https://cdn.example.test/audio.m4a' },
      ],
    };
    const download = vi.fn().mockResolvedValue([{
      name: `fixture.${output}`,
      mimeType: output === 'mp3' ? 'audio/mpeg' : 'video/mp4',
      data: new Uint8Array([1, 2, 3]),
    }]);
    const runtime = {
      extractInfo: vi.fn().mockResolvedValue(info),
      download,
      terminate: vi.fn(),
    } as unknown as YtDlp;
    const runtimeFactory = vi.fn().mockResolvedValue(runtime);
    const browserUserAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0';
    const engine = new YtDlpWasmEngine({
      pyodideIndexURL: 'https://assets.example.test/pyodide/',
      ffmpegCoreURL: 'https://assets.example.test/ffmpeg/',
      wheelManifestURL: 'https://assets.example.test/wheel.json',
    }, runtimeFactory);

    const inspection = await engine.extract({
      pageUrl: 'https://video.example.test/watch/fixture',
      output,
      browserCookieJar: cookies,
      browserUserAgent,
    });
    expect(runtime.extractInfo).toHaveBeenCalledWith(
      'https://video.example.test/watch/fixture', expect.objectContaining({
        no_warnings: false,
        http_headers: { 'User-Agent': browserUserAgent },
      }),
    );
    const selected = inspection.formats.find((format) => format.id === formatId);
    expect(selected).toBeDefined();
    expect(inspection.previewUrl).toBe('https://cdn.example.test/video.mp4');

    const file = await engine.download({
      pageUrl: 'https://video.example.test/watch/fixture',
      output,
      browserUserAgent,
    }, selected!.sourceRef);

    expect(download).toHaveBeenCalledWith(info, expect.objectContaining({
      ...expectedOptions,
      http_headers: { 'User-Agent': browserUserAgent },
    }), expect.any(Object));
    expect(file.bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(runtimeFactory).toHaveBeenCalledWith(expect.objectContaining({ cookies }));

    engine.clearSession();
    expect(runtime.terminate).toHaveBeenCalledTimes(cookies ? 1 : 0);
  });

  it('releases retained format metadata without tearing down the reusable cookie-free runtime', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ wheel: 'https://assets.example.test/yt-dlp.whl' }),
    })));
    const runtime = {
      extractInfo: vi.fn().mockResolvedValue({
        formats: [{ format_id: 'audio-128', ext: 'm4a', vcodec: 'none', acodec: 'mp4a' }],
      }),
      download: vi.fn(),
      terminate: vi.fn(),
    } as unknown as YtDlp;
    const runtimeFactory = vi.fn().mockResolvedValue(runtime);
    const engine = new YtDlpWasmEngine({
      pyodideIndexURL: 'https://assets.example.test/pyodide/',
      ffmpegCoreURL: 'https://assets.example.test/ffmpeg/',
      wheelManifestURL: 'https://assets.example.test/wheel.json',
    }, runtimeFactory);
    const request = { pageUrl: 'https://video.example.test/watch/fixture', output: 'mp3' as const };
    const inspection = await engine.extract(request);
    const selected = inspection.formats[0];

    engine.clearSession();

    await expect(engine.download(request, selected!.sourceRef))
      .rejects.toThrow('The selected format expired. Inspect the page again.');
    expect(runtime.terminate).not.toHaveBeenCalled();
    expect(runtimeFactory).toHaveBeenCalledTimes(1);
  });

  it('restarts the bundled runtime after cancelling an operation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ wheel: 'https://assets.example.test/yt-dlp.whl' }),
    })));
    const makeRuntime = () => ({
      extractInfo: vi.fn().mockResolvedValue({
        formats: [{ format_id: 'audio-128', ext: 'm4a', vcodec: 'none', acodec: 'mp4a' }],
      }),
      download: vi.fn(),
      terminate: vi.fn(),
    }) as unknown as YtDlp;
    const firstRuntime = makeRuntime();
    const secondRuntime = makeRuntime();
    const runtimeFactory = vi.fn()
      .mockResolvedValueOnce(firstRuntime)
      .mockResolvedValueOnce(secondRuntime);
    const engine = new YtDlpWasmEngine({
      pyodideIndexURL: 'https://assets.example.test/pyodide/',
      ffmpegCoreURL: 'https://assets.example.test/ffmpeg/',
      wheelManifestURL: 'https://assets.example.test/wheel.json',
    }, runtimeFactory);
    const request = { pageUrl: 'https://video.example.test/watch/fixture', output: 'mp3' as const };

    await engine.extract(request);
    engine.cancel();
    const result = await engine.extract(request);

    expect(result.formats).toHaveLength(1);
    expect(firstRuntime.terminate).toHaveBeenCalledOnce();
    expect(runtimeFactory).toHaveBeenCalledTimes(2);
    expect(secondRuntime.extractInfo).toHaveBeenCalledOnce();
  });

  it('terminates a runtime that finishes initializing after cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ wheel: 'https://assets.example.test/yt-dlp.whl' }),
    })));
    let finishInitialization!: (runtime: YtDlp) => void;
    const runtime = {
      extractInfo: vi.fn(),
      terminate: vi.fn(),
    } as unknown as YtDlp;
    const runtimeFactory = vi.fn(() => new Promise<YtDlp>((resolve) => {
      finishInitialization = resolve;
    }));
    const engine = new YtDlpWasmEngine({
      pyodideIndexURL: 'https://assets.example.test/pyodide/',
      ffmpegCoreURL: 'https://assets.example.test/ffmpeg/',
      wheelManifestURL: 'https://assets.example.test/wheel.json',
    }, runtimeFactory);
    const extraction = engine.extract({
      pageUrl: 'https://video.example.test/watch/fixture', output: 'mp4',
    });
    await vi.waitFor(() => expect(runtimeFactory).toHaveBeenCalledOnce());

    engine.cancel();
    finishInitialization(runtime);

    await expect(extraction).rejects.toThrow('Extraction was cancelled.');
    expect(runtime.terminate).toHaveBeenCalledOnce();
    expect(runtime.extractInfo).not.toHaveBeenCalled();
  });

  it('uses download warnings to classify a rejected format request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ wheel: 'https://assets.example.test/yt-dlp.whl' }),
    })));
    let writeLog: YtDlpOptions['onLog'];
    const runtime = {
      extractInfo: vi.fn().mockResolvedValue({
        formats: [{ format_id: 'audio-128', ext: 'm4a', vcodec: 'none', acodec: 'mp4a' }],
      }),
      download: vi.fn(async () => {
        writeLog?.('WARNING: HTTP Error 403: Forbidden', 'stderr');
        throw new Error('Requested format is not available');
      }),
      terminate: vi.fn(),
    } as unknown as YtDlp;
    const engine = new YtDlpWasmEngine({
      pyodideIndexURL: 'https://assets.example.test/pyodide/',
      ffmpegCoreURL: 'https://assets.example.test/ffmpeg/',
      wheelManifestURL: 'https://assets.example.test/wheel.json',
    }, async (options) => {
      writeLog = options.onLog;
      return runtime;
    });
    const request = { pageUrl: 'https://video.example.test/watch/fixture', output: 'mp3' as const };
    const inspection = await engine.extract(request);
    const selected = inspection.formats[0];
    expect(selected).toBeDefined();

    await expect(engine.download(request, selected!.sourceRef))
      .rejects.toMatchObject({ code: 'network-error' });
  });

});
