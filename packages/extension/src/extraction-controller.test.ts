import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EngineRegistry,
  ExtractionEngine,
  ExtractionRequest,
} from '@unfoxy/extractor';
import { ExtractionController, type ExtractionTimeouts } from './extraction-controller.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ExtractionController', () => {
  it('reuses recent formats for the same tab and output', async () => {
    const engine = createEngine();
    const { controller } = setup(engine);

    const first = await controller.inspect('request-first', 7, 'mp4');
    const second = await controller.inspect('request-second', 7, 'mp4');

    expect(first).toMatchObject({ type: 'EXTRACT_PAGE_RESULT', ok: true });
    expect(second).toMatchObject({ type: 'EXTRACT_PAGE_RESULT', requestId: 'request-second', ok: true });
    expect(engine.extract).toHaveBeenCalledOnce();
    expect(engine.clearSession).not.toHaveBeenCalled();
  });

  it('scopes preview referrers to the selected inspection and exact preview URL', async () => {
    const engine = createEngine();
    const { controller } = setup(engine);

    const result = await controller.inspect('request-1', 7, 'mp4');
    expect(result).toMatchObject({ type: 'EXTRACT_PAGE_RESULT', ok: true });
    expect(controller.startPreview('request-1', 8)).toEqual({ ok: false });
    expect(controller.startPreview('request-1', 7)).toEqual({ ok: true });
    expect(controller.refererForRequest('moz-extension://unfoxy-id/smoke.html', 'https://cdn.example.test/preview.mp4'))
      .toBe('https://video.example.test/');
    expect(controller.refererForRequest('moz-extension://unfoxy-id/smoke.html', 'https://cdn.example.test/other.mp4'))
      .toBeUndefined();
    expect(controller.refererForRequest('moz-extension://unfoxy-id/popup.html', 'https://cdn.example.test/other.mp4'))
      .toBeUndefined();

    controller.stopPreview('request-1', 7);
    expect(controller.refererForRequest('moz-extension://unfoxy-id/smoke.html', 'https://cdn.example.test/preview.mp4'))
      .toBeUndefined();

    controller.startPreview('request-1', 7);
    await controller.release('request-1');
    expect(controller.refererForRequest('moz-extension://unfoxy-id/smoke.html', 'https://cdn.example.test/preview.mp4'))
      .toBeUndefined();
    expect(engine.clearSession).toHaveBeenCalledTimes(1);
  });

  it('releases the heavy runtime when the popup closes with an inspection loaded', async () => {
    const engine = createEngine();
    const { controller } = setup(engine);
    await controller.inspect('request-close', 7, 'mp4');

    await controller.release('request-close', true);

    expect(engine.releaseRuntime).toHaveBeenCalledOnce();
    expect(engine.clearSession).not.toHaveBeenCalled();
  });

  it('keeps the thumbnail preview usable after output selection releases format metadata', async () => {
    const engine = createEngine();
    const { controller } = setup(engine);
    await controller.inspect('request-preview', 7, 'mp4');

    await controller.release('request-preview');

    expect(engine.clearSession).toHaveBeenCalledOnce();
    expect(controller.startPreview('request-preview', 7)).toEqual({ ok: true });
    expect(controller.refererForRequest('moz-extension://unfoxy-id/smoke.html', 'https://cdn.example.test/preview.mp4'))
      .toBe('https://video.example.test/');

    await controller.release('next-selection', true);

    expect(controller.startPreview('request-preview', 7)).toEqual({ ok: false });
    expect(engine.releaseRuntime).toHaveBeenCalledOnce();
    expect(controller.refererForRequest('moz-extension://unfoxy-id/smoke.html', 'https://cdn.example.test/preview.mp4'))
      .toBeUndefined();
  });

  it('sends the active page referer only for the yt-dlp worker, never another extension page', async () => {
    const engine = createEngine();
    const { controller } = setup(engine);
    let finishExtraction!: () => void;
    const extractionGate = new Promise<void>((resolve) => { finishExtraction = resolve; });
    (engine.extract as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      await extractionGate;
      return {
        providerId: 'fixture',
        title: 'Fixture video',
        formats: [{
          id: 'format-1', sourceRef: 'format-1', label: '360p · MP4',
          container: 'mp4', hasVideo: true, hasAudio: true,
        }],
      };
    });
    const inspection = controller.inspect('request-referer-scope', 7, 'mp4');
    await vi.waitFor(() => expect(engine.extract).toHaveBeenCalled());

    expect(controller.refererForRequest('moz-extension://unfoxy-id/worker.mjs', 'https://cdn.example.test/video.mp4'))
      .toBe('https://video.example.test/');
    expect(controller.refererForRequest('moz-extension://unfoxy-id/background.js', 'https://other.example.test/request'))
      .toBeUndefined();
    expect(controller.refererForRequest('https://unrelated.example.test/page', 'https://other.example.test/request'))
      .toBeUndefined();
    finishExtraction();
    await inspection;
  });

  it('rejects stale or forged format selections and saves a valid result through Firefox Downloads', async () => {
    const engine = createEngine();
    const { controller, download, downloadChangedListeners } = setup(engine);
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unfoxy-result');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    await controller.inspect('request-2', 7, 'mp4');
    const wrongTab = await controller.download('request-2', 8, 'mp4', 'format-1');
    const forgedFormat = await controller.download('request-2', 7, 'mp4', 'format-forged');
    expect(wrongTab).toMatchObject({ type: 'DOWNLOAD_EXTRACTED_RESULT', ok: false });
    expect(forgedFormat).toMatchObject({ type: 'DOWNLOAD_EXTRACTED_RESULT', ok: false });
    expect(engine.download).not.toHaveBeenCalled();

    const result = await controller.download('request-2', 7, 'mp4', 'format-1');
    expect(result).toEqual({ type: 'DOWNLOAD_EXTRACTED_RESULT', requestId: 'request-2', ok: true });
    expect(engine.download).toHaveBeenCalledWith(
      expect.objectContaining({ pageUrl: 'https://video.example.test/watch/123', output: 'mp4' }),
      'format-1',
      expect.any(Function),
    );
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(download).toHaveBeenCalledWith({
      url: 'blob:unfoxy-result',
      filename: 'Fixture_video.mp4',
      saveAs: true,
    });
    expect(revokeObjectURL).not.toHaveBeenCalled();
    downloadChangedListeners[0]?.({ id: 1, state: { current: 'complete' } });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:unfoxy-result');
    expect(engine.releaseRuntime).toHaveBeenCalledOnce();
    expect(controller.getActiveDownload(7, 'https://video.example.test/watch/123')).toMatchObject({
      type: 'EXTRACTION_ACTIVITY',
      tabId: 7,
      downloading: false,
      completed: true,
      title: 'Fixture video',
    });
    expect(controller.getActiveDownload(7, 'https://video.example.test/watch/999')).toEqual({
      type: 'EXTRACTION_ACTIVITY',
      tabId: 7,
      downloading: false,
    });
    controller.clearTab(7);
    expect(controller.getActiveDownload(7)).toEqual({
      type: 'EXTRACTION_ACTIVITY',
      tabId: 7,
      downloading: false,
    });
  });

  it('revokes the Blob URL immediately when Firefox rejects the download request', async () => {
    const engine = createEngine();
    const { controller, download } = setup(engine);
    download.mockRejectedValueOnce(new Error('Downloads permission is unavailable'));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unfoxy-failed-download');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    await controller.inspect('request-failed-download', 7, 'mp4');
    const result = await controller.download('request-failed-download', 7, 'mp4', 'format-1');

    expect(result).toMatchObject({ type: 'DOWNLOAD_EXTRACTED_RESULT', ok: false });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:unfoxy-failed-download');
  });

  it('cancels an active extraction engine operation without passing a partial file to Firefox', async () => {
    const engine = createEngine();
    const { controller, download } = setup(engine);
    let rejectDownload!: (error: Error) => void;
    (engine.download as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise((_resolve, reject) => {
      rejectDownload = reject;
    }));
    (engine.cancel as ReturnType<typeof vi.fn>).mockImplementation(() => {
      rejectDownload(new Error('worker terminated'));
    });
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:partial-result');

    await controller.inspect('request-cancel', 7, 'mp4');
    const pendingDownload = controller.download('request-cancel', 7, 'mp4', 'format-1');
    await vi.waitFor(() => expect(engine.download).toHaveBeenCalled());

    expect(controller.cancel('request-cancel')).toEqual({ ok: true });
    await expect(pendingDownload).resolves.toMatchObject({
      type: 'DOWNLOAD_EXTRACTED_RESULT', ok: false, errorCode: 'cancelled',
    });
    expect(engine.cancel).toHaveBeenCalledOnce();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('cancels a site inspection that exceeds its deadline and returns a retryable error', async () => {
    const engine = createEngine();
    const { controller } = setup(engine, false, { inspectMs: 5, downloadMs: 100 });
    (engine.extract as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}));

    const result = await controller.inspect('request-inspect-timeout', 7, 'mp4');

    expect(result).toMatchObject({
      type: 'EXTRACT_PAGE_RESULT', ok: false, errorCode: 'network-error', errorRetryable: true,
    });
    expect(engine.cancel).toHaveBeenCalledOnce();
    expect(engine.clearSession).toHaveBeenCalledOnce();
  });

  it('cancels a site download that exceeds its deadline and never saves a partial file', async () => {
    const engine = createEngine();
    const { controller, download } = setup(engine, false, { inspectMs: 100, downloadMs: 5 });
    (engine.download as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}));
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:timed-out-file');

    await controller.inspect('request-download-timeout', 7, 'mp4');
    const result = await controller.download('request-download-timeout', 7, 'mp4', 'format-1');

    expect(result).toMatchObject({
      type: 'DOWNLOAD_EXTRACTED_RESULT', ok: false, errorCode: 'network-error', errorRetryable: true,
    });
    expect(engine.cancel).toHaveBeenCalledOnce();
    expect(engine.releaseRuntime).toHaveBeenCalledOnce();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('passes only the active page cookie jar to the engine and clears the session on release', async () => {
    const engine = createEngine();
    const { controller, cookiesGetAll } = setup(engine, true);
    const sessionCookie = {
      domain: '.video.example.test',
      path: '/',
      name: 'session',
      value: 'private-session-value',
      httpOnly: true,
      secure: true,
      session: true,
    };

    cookiesGetAll.mockResolvedValue([sessionCookie]);
    const result = await controller.inspect('request-3', 7, 'mp4', true);

    expect(cookiesGetAll).toHaveBeenCalledWith({ url: 'https://video.example.test/watch/123' });
    expect(engine.extract).toHaveBeenCalledWith(
      expect.objectContaining({
        pageUrl: 'https://video.example.test/watch/123',
        browserCookieJar: '# Netscape HTTP Cookie File\n#HttpOnly_.video.example.test\tTRUE\t/\tTRUE\t0\tsession\tprivate-session-value\n',
      }),
      expect.any(Function),
    );
    expect(JSON.stringify(result)).not.toContain('private-session-value');

    await controller.release('request-3');
    expect(engine.clearSession).toHaveBeenCalledTimes(1);
  });
});

function createEngine(): ExtractionEngine {
  return {
    id: 'fixture',
    availability: 'available',
    supports: vi.fn(async () => undefined),
    extract: vi.fn(async (_request: ExtractionRequest) => ({
      providerId: 'fixture',
      title: 'Fixture video',
      previewUrl: 'https://cdn.example.test/preview.mp4',
      formats: [{
        id: 'format-1',
        sourceRef: 'format-1',
        label: '360p · MP4',
        container: 'mp4' as const,
        hasVideo: true,
        hasAudio: true,
      }],
    })),
    download: vi.fn(async () => ({
      name: 'Fixture video.mp4',
      mimeType: 'video/mp4',
      bytes: new Uint8Array([1, 2, 3]),
    })),
    clearSession: vi.fn(),
    cancel: vi.fn(),
    releaseRuntime: vi.fn(),
    terminate: vi.fn(),
  };
}

function setup(engine: ExtractionEngine, cookiePermission = false, timeouts?: ExtractionTimeouts): {
  controller: ExtractionController;
  download: ReturnType<typeof vi.fn>;
  cookiesGetAll: ReturnType<typeof vi.fn>;
  downloadChangedListeners: Array<Parameters<typeof browser.downloads.onChanged.addListener>[0]>;
} {
  const download = vi.fn(async () => 1);
  const cookiesGetAll = vi.fn(async () => []);
  const downloadChangedListeners: Array<Parameters<typeof browser.downloads.onChanged.addListener>[0]> = [];
  vi.stubGlobal('browser', {
    tabs: { get: vi.fn(async () => ({
      id: 7,
      url: 'https://video.example.test/watch/123',
      title: 'Fixture video',
    })) },
    runtime: {
      sendMessage: vi.fn(async () => undefined),
      getURL: vi.fn((path: string) => `moz-extension://unfoxy-id/${path}`),
    },
    permissions: { contains: vi.fn(async () => cookiePermission) },
    cookies: { getAll: cookiesGetAll },
    downloads: {
      download,
      search: vi.fn(async () => [{ id: 1, state: 'in_progress' }]),
      onChanged: {
        addListener: vi.fn((listener: Parameters<typeof browser.downloads.onChanged.addListener>[0]) => {
          downloadChangedListeners.push(listener);
        }),
        removeListener: vi.fn(),
      },
    },
  });
  vi.stubGlobal('navigator', { userAgent: 'Firefox fixture' });
  const registry: EngineRegistry = {
    list: () => [engine],
    resolve: vi.fn(async () => engine),
  };
  return {
    controller: new ExtractionController(registry, timeouts),
    download, cookiesGetAll, downloadChangedListeners,
  };
}
