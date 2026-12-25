import {
  createEngineRegistry,
  ExtractionFailure,
  type EngineRegistry,
  type ExtractedFormat,
  type ExtractionEngine,
  type ExtractionRequest,
} from '@unfoxy/extractor';
import { isJspiAvailable, YtDlpWasmEngine } from '@unfoxy/extractor-wasm';
import type { DownloadOutput, ExtensionMessage } from '@unfoxy/shared';
import { serializeCookieJar } from './cookie-jar.js';
import {
  createDownloadResource,
  releaseDownloadResourceWhenComplete,
} from './download-resource.js';

interface Inspection {
  tabId: number;
  engine: ExtractionEngine;
  request: ExtractionRequest;
  title: string;
  providerId: string;
  durationSeconds?: number;
  createdAt: number;
  previewUrl?: string;
  thumbnailUrl?: string;
  formats: Map<string, ExtractedFormat>;
}

interface ActiveOperation {
  requestId: string;
  kind: 'inspect' | 'download';
  tabId: number;
  engine?: ExtractionEngine;
  cancelled: boolean;
  percent?: number;
}

export interface ExtractionTimeouts {
  inspectMs: number;
  downloadMs: number;
}

const DEFAULT_TIMEOUTS: ExtractionTimeouts = {
  inspectMs: 90_000,
  downloadMs: 30 * 60_000,
};
const INSPECTION_CACHE_MS = 5 * 60_000;

/** Owns the expensive extraction runtime outside the short-lived popup. */
export class ExtractionController {
  private readonly registry: EngineRegistry;
  private readonly inspections = new Map<string, Inspection>();
  private queue: Promise<void> = Promise.resolve();
  private activeExtractionReferer: string | undefined;
  private activePreview: { requestId: string; tabId: number; url: string; referer: string } | undefined;
  private activeOperation: ActiveOperation | undefined;
  private activeDownload: {
    requestId: string;
    tabId: number;
    pageUrl: string;
    title: string;
    thumbnailUrl?: string;
    durationSeconds?: number;
    output: 'mp4' | 'mp3';
    formatCount: number;
    percent?: number;
  } | undefined;
  private readonly completedDownloads = new Map<
    number,
    {
      pageUrl: string;
      title: string;
      thumbnailUrl?: string;
      durationSeconds?: number;
      output: 'mp4' | 'mp3';
      formatCount: number;
      completedAt: number;
    }
  >();

  refererForRequest(originUrl: string | undefined, requestUrl: string): string | undefined {
    if (!originUrl) return undefined;
    try {
      const origin = new URL(originUrl);
      const extensionBase = new URL(browser.runtime.getURL(''));
      if (origin.protocol !== extensionBase.protocol || origin.host !== extensionBase.host) return undefined;
      const extractorWorker = new URL(browser.runtime.getURL('worker.mjs'));
      if (this.activeExtractionReferer && origin.pathname === extractorWorker.pathname) {
        return this.activeExtractionReferer;
      }
      if (this.activePreview?.url === requestUrl) return this.activePreview.referer;
    } catch {
      return undefined;
    }
    return undefined;
  }

  constructor(
    registry?: EngineRegistry,
    private readonly timeouts: ExtractionTimeouts = DEFAULT_TIMEOUTS,
    private readonly getPromptSaveAs: () => boolean = () => true,
  ) {
    if (registry) {
      this.registry = registry;
    } else {
      const runtimeBase = browser.runtime.getURL('runtime/');
      this.registry = createEngineRegistry([new YtDlpWasmEngine({
        pyodideIndexURL: `${runtimeBase}pyodide/`,
        ffmpegCoreURL: `${runtimeBase}ffmpeg/`,
        wheelManifestURL: `${runtimeBase}wheel.json`,
      })]);
    }
  }

  inspect(
    requestId: string,
    tabId: number,
    output: DownloadOutput,
    useBrowserCookies = false,
  ): Promise<ExtensionMessage> {
    return this.enqueue(async () => {
      const operation: ActiveOperation = { requestId, tabId, kind: 'inspect', cancelled: false };
      this.activeOperation = operation;
      let engine: ExtractionEngine | undefined;
      this.activeExtractionReferer = undefined;
      this.activePreview = undefined;
      try {
        const tab = await browser.tabs.get(tabId);
        if (operation.cancelled) return cancelledResult(requestId, 'EXTRACT_PAGE_RESULT');
        const pageUrl = tab.url ?? '';
        if (!/^https?:\/\//i.test(pageUrl)) {
          throw new ExtractionFailure('unsupported-site', 'Open a public web page to extract media.', false);
        }
        this.completedDownloads.delete(tabId);
        this.activeExtractionReferer = `${new URL(pageUrl).origin}/`;
        if (!useBrowserCookies) {
          const cached = [...this.inspections.entries()].find(([, inspection]) =>
            inspection.tabId === tabId
            && inspection.request.pageUrl === pageUrl
            && inspection.request.output === output
            && inspection.formats.size > 0
            && Date.now() - inspection.createdAt < INSPECTION_CACHE_MS,
          );
          if (cached) {
            const [, inspection] = cached;
            this.inspections.set(requestId, inspection);
            return inspectionResult(requestId, inspection);
          }
        }
        for (const inspection of new Set(this.inspections.values())) {
          await inspection.engine.clearSession?.();
        }
        this.inspections.clear();
        engine = await this.registry.resolve(pageUrl);
        operation.engine = engine;
        if (operation.cancelled) return cancelledResult(requestId, 'EXTRACT_PAGE_RESULT');
        if (!engine) {
          if (!isJspiAvailable()) {
            throw new ExtractionFailure('engine-unavailable', 'Site extraction requires Firefox 153 or newer.');
          }
          throw new ExtractionFailure('unsupported-site', 'No installed extractor supports this page.');
        }
        const request: ExtractionRequest = {
          pageUrl,
          pageTitle: tab.title ?? '',
          output,
          browserCookieJar: useBrowserCookies ? await readBrowserCookieJar(pageUrl) : undefined,
          browserUserAgent: navigator.userAgent,
        };
        if (operation.cancelled) return cancelledResult(requestId, 'EXTRACT_PAGE_RESULT');
        const result = await withOperationTimeout(
          engine.extract(request, (progress) => {
            this.emit({
              type: 'EXTRACTION_PROGRESS', requestId, stage: progress.stage,
              percent: progress.percent, message: progress.message,
            });
          }),
          this.timeouts.inspectMs,
          () => engine?.cancel?.(),
          'Site inspection timed out. The page or platform did not respond; you can retry.',
        );
        if (operation.cancelled) return cancelledResult(requestId, 'EXTRACT_PAGE_RESULT');
        const formats = result.formats;
        if (!formats.length) {
          throw new ExtractionFailure('format-unavailable', `No ${output.toUpperCase()} formats are available.`);
        }
        this.inspections.set(requestId, {
          tabId, engine, request, title: result.title, providerId: result.providerId,
          durationSeconds: result.durationSeconds, createdAt: Date.now(),
          previewUrl: result.previewUrl, thumbnailUrl: result.thumbnailUrl,
          formats: new Map(formats.map((format) => [format.sourceRef, format])),
        });
        return {
          type: 'EXTRACT_PAGE_RESULT', requestId, ok: true, title: result.title,
          providerId: result.providerId,
          thumbnailUrl: result.thumbnailUrl,
          previewUrl: result.previewUrl,
          durationSeconds: result.durationSeconds,
          formats: formats.map(({ id, sourceRef, label, hasVideo, hasAudio, height }) => ({
            id, sourceRef, label, hasVideo, hasAudio, height,
          })),
        };
      } catch (error) {
        if (operation.cancelled) return cancelledResult(requestId, 'EXTRACT_PAGE_RESULT');
        await engine?.clearSession?.();
        const failure = toExtractionFailure(error);
        return {
          type: 'EXTRACT_PAGE_RESULT', requestId, ok: false,
          errorCode: failure.code, errorRetryable: failure.retryable, error: failure.message,
        };
      } finally {
        if (this.activeOperation === operation) this.activeOperation = undefined;
        this.activeExtractionReferer = undefined;
      }
    });
  }

  download(
    requestId: string,
    tabId: number,
    output: DownloadOutput,
    sourceRef: string,
  ): Promise<ExtensionMessage> {
    return this.enqueue(async () => {
      const operation: ActiveOperation = { requestId, tabId, kind: 'download', cancelled: false };
      this.activeOperation = operation;
      const inspection = this.inspections.get(requestId);
      if (!inspection || inspection.tabId !== tabId || inspection.request.output !== output) {
        if (this.activeOperation === operation) this.activeOperation = undefined;
        return {
          type: 'DOWNLOAD_EXTRACTED_RESULT', requestId, ok: false,
          errorCode: 'format-unavailable', errorRetryable: true,
          error: 'Formats expired. Inspect the page again.',
        };
      }
      if (!inspection.formats.has(sourceRef)) {
        if (this.activeOperation === operation) this.activeOperation = undefined;
        return {
          type: 'DOWNLOAD_EXTRACTED_RESULT', requestId, ok: false,
          errorCode: 'format-unavailable', errorRetryable: false,
          error: 'Selected format is invalid.',
        };
      }
      this.activeExtractionReferer = `${new URL(inspection.request.pageUrl).origin}/`;
      operation.engine = inspection.engine;
      this.activeDownload = {
        requestId,
        tabId,
        pageUrl: inspection.request.pageUrl,
        title: inspection.title,
        thumbnailUrl: inspection.thumbnailUrl,
        durationSeconds: inspection.durationSeconds,
        output: output === 'mp3' ? 'mp3' : 'mp4',
        formatCount: inspection.formats.size,
      };
      try {
        const file = await withOperationTimeout(
          inspection.engine.download(inspection.request, sourceRef, (progress) => {
            operation.percent = progress.percent;
            if (this.activeDownload?.requestId === requestId) this.activeDownload.percent = progress.percent;
            this.emit({
              type: 'EXTRACTION_PROGRESS', requestId, stage: progress.stage,
              percent: progress.percent, message: progress.message,
            });
          }),
          this.timeouts.downloadMs,
          () => inspection.engine.cancel?.(),
          'The site download timed out before the file was ready. You can retry.',
        );
        if (operation.cancelled) {
          this.deleteInspectionAliases(inspection);
          return cancelledResult(requestId, 'DOWNLOAD_EXTRACTED_RESULT');
        }
        const downloadResource = await createDownloadResource(file);
        let downloadId: number;
        try {
          downloadId = await browser.downloads.download({
            url: downloadResource.url,
            filename: `${safeFilename(inspection.title || file.name)}.${output}`,
            saveAs: this.getPromptSaveAs(),
          });
        } catch (error) {
          downloadResource.release();
          throw error;
        }
        releaseDownloadResourceWhenComplete(downloadId, downloadResource);
        const completedSummary = {
          pageUrl: inspection.request.pageUrl,
          title: inspection.title,
          thumbnailUrl: inspection.thumbnailUrl,
          durationSeconds: inspection.durationSeconds,
          output: (output === 'mp3' ? 'mp3' : 'mp4') as 'mp4' | 'mp3',
          formatCount: inspection.formats.size,
          completedAt: Date.now(),
        };
        this.completedDownloads.set(tabId, completedSummary);
        await releaseEngineRuntime(inspection.engine);
        this.deleteInspectionAliases(inspection);
        this.emit({ type: 'EXTRACTION_PROGRESS', requestId, stage: 'completed', percent: 100, message: 'Download sent to Firefox.' });
        return { type: 'DOWNLOAD_EXTRACTED_RESULT', requestId, ok: true };
      } catch (error) {
        if (operation.cancelled) {
          this.deleteInspectionAliases(inspection);
          return cancelledResult(requestId, 'DOWNLOAD_EXTRACTED_RESULT');
        }
        this.deleteInspectionAliases(inspection);
        await releaseEngineRuntime(inspection.engine);
        const failure = toExtractionFailure(error);
        return {
          type: 'DOWNLOAD_EXTRACTED_RESULT', requestId, ok: false,
          errorCode: failure.code, errorRetryable: failure.retryable, error: failure.message,
        };
      } finally {
        if (this.activeOperation === operation) this.activeOperation = undefined;
        if (this.activeDownload?.requestId === requestId) this.activeDownload = undefined;
        this.activeExtractionReferer = undefined;
      }
    });
  }

  cancel(requestId: string): { ok: boolean } {
    const operation = this.activeOperation;
    if (!operation || operation.requestId !== requestId) return { ok: false };
    operation.cancelled = true;
    operation.engine?.cancel?.();
    return { ok: true };
  }

  clearTab(tabId: number): void {
    this.completedDownloads.delete(tabId);
  }

  getActiveDownload(tabId: number, currentPageUrl?: string): Extract<ExtensionMessage, { type: 'EXTRACTION_ACTIVITY' }> {
    const download = this.activeDownload;
    if (download && download.tabId === tabId) {
      return { type: 'EXTRACTION_ACTIVITY', downloading: true, ...download };
    }
    const completed = this.completedDownloads.get(tabId);
    if (
      completed &&
      Date.now() - completed.completedAt < INSPECTION_CACHE_MS &&
      (!currentPageUrl || currentPageUrl === completed.pageUrl)
    ) {
      return {
        type: 'EXTRACTION_ACTIVITY',
        tabId,
        downloading: false,
        completed: true,
        pageUrl: completed.pageUrl,
        title: completed.title,
        thumbnailUrl: completed.thumbnailUrl,
        durationSeconds: completed.durationSeconds,
        output: completed.output,
        formatCount: completed.formatCount,
      };
    }
    return { type: 'EXTRACTION_ACTIVITY', tabId, downloading: false };
  }

  private deleteInspectionAliases(inspection: Inspection): void {
    for (const [requestId, candidate] of this.inspections) {
      if (candidate === inspection) this.inspections.delete(requestId);
    }
  }

  release(requestId: string, closePopup = false): Promise<{ ok: true }> {
    return this.enqueue(async () => {
      if (closePopup) {
        const engines = new Set([...this.inspections.values()].map((inspection) => inspection.engine));
        this.inspections.clear();
        this.activePreview = undefined;
        await Promise.all([...engines].map(releaseEngineRuntime));
        return { ok: true };
      }

      const inspection = this.inspections.get(requestId);
      if (!inspection) return { ok: true };
      // Output changes invalidate format references, but retain the small
      // preview URL and page context for the thumbnail already in the popup.
      inspection.formats.clear();
      inspection.request = {
        pageUrl: inspection.request.pageUrl,
        pageTitle: inspection.request.pageTitle,
        output: inspection.request.output,
      };
      if (this.activePreview?.requestId === requestId) this.activePreview = undefined;
      await inspection.engine.clearSession?.();
      return { ok: true };
    });
  }

  startPreview(requestId: string, tabId: number): { ok: boolean } {
    const inspection = this.inspections.get(requestId);
    if (!inspection || inspection.tabId !== tabId || !inspection.previewUrl) return { ok: false };
    this.activePreview = {
      requestId, tabId, url: inspection.previewUrl,
      referer: `${new URL(inspection.request.pageUrl).origin}/`,
    };
    return { ok: true };
  }

  stopPreview(requestId: string, tabId: number): { ok: true } {
    if (this.activePreview?.requestId === requestId && this.activePreview.tabId === tabId) {
      this.activePreview = undefined;
    }
    return { ok: true };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private emit(message: ExtensionMessage): void {
    void browser.runtime.sendMessage(message).catch(() => {
      // Progress is opportunistic; the background operation survives popup closure.
    });
  }
}

function withOperationTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  cancel: () => void,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        cancel();
      } catch {
        // Keep the bounded operation failure even if an engine's cancel hook fails.
      }
      reject(new ExtractionFailure('network-error', message, true));
    }, timeoutMs);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

function safeFilename(value: string): string {
  return value.replace(/\.(mp4|mp3|webm|m4a|mkv)$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 160) || 'unfoxy-video';
}

async function releaseEngineRuntime(engine: ExtractionEngine): Promise<void> {
  if (engine.releaseRuntime) await engine.releaseRuntime();
  else await engine.clearSession?.();
}

function cancelledResult(
  requestId: string,
  type: 'EXTRACT_PAGE_RESULT' | 'DOWNLOAD_EXTRACTED_RESULT',
): ExtensionMessage {
  return {
    type,
    requestId,
    ok: false,
    errorCode: 'cancelled',
    errorRetryable: true,
    error: 'Extraction cancelled.',
  };
}

function inspectionResult(requestId: string, inspection: Inspection): ExtensionMessage {
  return {
    type: 'EXTRACT_PAGE_RESULT', requestId, ok: true,
    title: inspection.title,
    providerId: inspection.providerId,
    thumbnailUrl: inspection.thumbnailUrl,
    previewUrl: inspection.previewUrl,
    durationSeconds: inspection.durationSeconds,
    formats: [...inspection.formats.values()].map(({ id, sourceRef, label, hasVideo, hasAudio, height }) => ({
      id, sourceRef, label, hasVideo, hasAudio, height,
    })),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toExtractionFailure(error: unknown): ExtractionFailure {
  return error instanceof ExtractionFailure
    ? error
    : new ExtractionFailure('unknown', errorMessage(error), true);
}

async function readBrowserCookieJar(pageUrl: string): Promise<string> {
  const permitted = await browser.permissions.contains({ permissions: ['cookies'] });
  if (!permitted) {
    throw new ExtractionFailure(
      'authentication-required',
      'Allow Unfoxy to use this site’s browser session, then retry.',
      false,
    );
  }
  const cookieJar = serializeCookieJar(await browser.cookies.getAll({ url: pageUrl }));
  if (!cookieJar) {
    throw new ExtractionFailure(
      'authentication-required',
      'No browser session cookies were found for this page.',
      false,
    );
  }
  return cookieJar;
}
