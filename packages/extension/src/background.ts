import { createMuxer, detectSegmentContainer, type MediaMuxer } from '@unfoxy/muxer';
import {
  classifyMediaCandidate,
  couldStartWithManifest,
  deriveStreamGroupKey,
  extractStreamTitle,
  formatQualityLabel,
  inferVariantFromUrl,
  mergeVariants,
  parseManifest,
  shouldProbeResponseForManifest,
  sniffManifestFormat,
} from '@unfoxy/parser';
import {
  DEFAULT_UNFOXY_PREFERENCES,
  MANIFEST_EXTENSIONS,
  STORAGE_KEYS,
  type AudioRendition,
  type ByteRange,
  type DetectedStream,
  type DownloadProgress,
  type ExtensionMessage,
  type ManifestFormat,
  type MediaVariant,
  type ParsedManifest,
  type StreamProtocol,
  type UnfoxyPreferences,
} from '@unfoxy/shared';
import { ExtractionController } from './extraction-controller.js';
import { loadPreferences, normalizePreferences } from './preferences.js';
import { withExtractionRequestHeaders } from './extraction-request-headers.js';
import { byteRangeHeader, selectByteRangeResponse } from './range-response.js';
import { createBlobDownloadResource, releaseDownloadResourceWhenComplete } from './download-resource.js';
import { DeferredCaptureQueue, type CaptureLane } from './deferred-capture-queue.js';
import { BlobManifestRegistry } from './blob-manifest-registry.js';
import { fetchSegmentsWithTokenRefresh } from './stream-retry.js';
import { TabNotifications } from './tab-notifications.js';
import { withTimeout } from './promise-timeout.js';
import { selectPreviewSegments, selectPreviewVariantUrl } from './quality-options.js';

interface TabStreamState {
  streams: DetectedStream[];
  childToStreamId: Map<string, string>;
  audioUrls: Set<string>;
  segmentUrls: Set<string>;
  queue: Promise<void>;
  lastPageUrl?: string;
}

interface CapturedRequestHeaders {
  referer?: string;
  origin?: string;
}

interface PageVideoSource {
  url: string;
  height?: number;
}

interface PagePreviewCandidate {
  thumbnailUrl?: string;
  title?: string;
  duration?: number;
  sources: PageVideoSource[];
  contextHint: string;
}

interface PagePreviewSnapshot {
  pageTitle: string;
  primaryThumbnailUrl?: string;
  candidates: PagePreviewCandidate[];
}

class DownloadCancelledError extends Error {
  constructor() {
    super('Download cancelled.');
    this.name = 'DownloadCancelledError';
  }
}

interface ActiveStreamDownload {
  jobId: string;
  streamId: string;
  tabId: number;
  controller: AbortController;
  latestProgress: DownloadProgress;
}

const MAX_MANIFEST_CAPTURE_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_PREVIEW_CACHE = 8;
const MEDIA_REQUEST_TIMEOUT_MS = 20_000;
const tabStates = new Map<number, TabStreamState>();
const tabNotifications = new TabNotifications();
const deferredCaptureQueue = new DeferredCaptureQueue();
const blobManifestRegistry = new BlobManifestRegistry();
const pendingCaptures = new Map<string, Promise<string | null>>();
const pendingRequestHeaders = new Map<string, CapturedRequestHeaders>();
const cdnHeaderOverrides = new Map<string, CapturedRequestHeaders>();
const activeStreamDownloads = new Map<string, ActiveStreamDownload>();
const streamPreviewCache = new Map<string, { url: string; tabId: number }>();
const inFlightStreamPreviews = new Map<string, Promise<string | null>>();

let sharedFfmpegMuxer: MediaMuxer | null = null;
let sharedPassthroughMuxer: MediaMuxer | null = null;
let currentPreferences: UnfoxyPreferences = { ...DEFAULT_UNFOXY_PREFERENCES };
const extractionController = new ExtractionController(undefined, undefined, () => currentPreferences.promptSaveAs);

function applyPreferences(next: UnfoxyPreferences): void {
  currentPreferences = next;
  for (const tabId of tabStates.keys()) {
    updateBadge(tabId);
  }
}

void loadPreferences().then(applyPreferences);
browser.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName === 'local' && STORAGE_KEYS.PREFERENCES in changes) {
    applyPreferences(normalizePreferences(changes[STORAGE_KEYS.PREFERENCES]?.newValue));
  }
});

function getFfmpegMuxer(): MediaMuxer {
  if (!sharedFfmpegMuxer) {
    sharedFfmpegMuxer = createMuxer('ffmpeg-wasm', {
      classWorkerURL: browser.runtime.getURL('ffmpeg/worker.js'),
      coreURL: browser.runtime.getURL('ffmpeg/ffmpeg-core.js'),
      wasmURL: browser.runtime.getURL('ffmpeg/ffmpeg-core.wasm'),
    });
  }
  return sharedFfmpegMuxer;
}

function getSelectedMuxer(): MediaMuxer {
  if (currentPreferences.preferredMuxer === 'passthrough') {
    if (!sharedPassthroughMuxer) {
      sharedPassthroughMuxer = createMuxer('passthrough');
    }
    return sharedPassthroughMuxer;
  }
  return getFfmpegMuxer();
}

function getTabState(tabId: number): TabStreamState {
  let state = tabStates.get(tabId);
  if (!state) {
    state = {
      streams: [],
      childToStreamId: new Map(),
      audioUrls: new Set(),
      segmentUrls: new Set(),
      queue: Promise.resolve(),
    };
    tabStates.set(tabId, state);
  }
  return state;
}

function enqueueTabTask(tabId: number, task: () => Promise<void>): void {
  const state = getTabState(tabId);
  state.queue = state.queue.then(task).catch((err) => {
    console.warn('[unfoxy] Tab task failed:', err);
  });
}

function getOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function registerCdnHeaders(url: string, headers?: CapturedRequestHeaders): void {
  if (!headers || (!headers.referer && !headers.origin)) {
    return;
  }
  const origin = getOrigin(url);
  if (origin) {
    cdnHeaderOverrides.set(origin, headers);
  }
}

function extractTotalBytes(
  statusCode: number,
  headers?: browser.webRequest.HttpHeaders,
): number | undefined {
  if (!headers) {
    return undefined;
  }
  const contentRange = headers.find((h) => h.name.toLowerCase() === 'content-range')?.value;
  if (contentRange) {
    const slashIdx = contentRange.lastIndexOf('/');
    if (slashIdx >= 0) {
      const total = Number(contentRange.slice(slashIdx + 1).trim());
      if (Number.isFinite(total) && total > 0) {
        return total;
      }
    }
  }

  if (statusCode === 200) {
    const contentLength = headers.find((h) => h.name.toLowerCase() === 'content-length')?.value;
    if (contentLength) {
      const len = Number(contentLength.trim());
      if (Number.isFinite(len) && len > 0) {
        return len;
      }
    }
  }

  return undefined;
}

function hasManifestPathname(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return MANIFEST_EXTENSIONS.some((ext) => pathname.endsWith(ext));
  } catch {
    return false;
  }
}

function protocolForFormat(format: ManifestFormat): StreamProtocol {
  return format === 'mpd' ? 'dash' : 'hls';
}

function updateBadge(tabId: number, markUnread = false): void {
  const count = tabStates.get(tabId)?.streams.length ?? 0;
  tabNotifications.streamsChanged(tabId, count, markUnread);
  void browser.action.setBadgeText({
    tabId,
    text: currentPreferences.showBadgeCount ? tabNotifications.badgeText(tabId, count) : '',
  });
}

function enqueueOrDeferStreamTask(
  tabId: number,
  lane: CaptureLane,
  key: string,
  task: () => Promise<void>,
): void {
  const buffered = deferredCaptureQueue.enqueue(tabId, lane, key, () => enqueueTabTask(tabId, task));
  if (!buffered) {
    enqueueTabTask(tabId, task);
  }
}

async function enableStreamCapture(tabId: number): Promise<void> {
  const tasks = deferredCaptureQueue.enable(tabId);
  for (const task of tasks) {
    task();
  }
  if (tasks.length > 0) {
    await getTabState(tabId).queue;
  }
}

function isValidParsedManifest(
  rawText: string,
  format: ManifestFormat,
  parsed: ParsedManifest,
): boolean {
  const trimmed = rawText.trimStart();
  if (format === 'm3u8' && !trimmed.startsWith('#EXTM3U')) {
    return false;
  }
  if (format === 'mpd' && !trimmed.includes('<MPD')) {
    return false;
  }
  return parsed.variants.length > 0 || parsed.segments.length > 0;
}

async function fetchTextInTab(tabId: number, url: string): Promise<string | null> {
  if (tabId < 0) {
    return null;
  }
  try {
    const results = await withTimeout(browser.scripting.executeScript({
      target: { tabId },
      args: [url, MEDIA_REQUEST_TIMEOUT_MS],
      func: async (targetUrl: string, timeoutMs: number) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(targetUrl, { credentials: 'include', signal: controller.signal });
          if (!res.ok) return null;
          return await res.text();
        } finally {
          clearTimeout(timer);
        }
      },
    }), MEDIA_REQUEST_TIMEOUT_MS + 1_000, 'Media request timed out.');
    const value = results[0]?.result;
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function createTimedAbortControl(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  if (externalSignal?.aborted) {
    throw new DownloadCancelledError();
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function fetchBytesWithTabFallback(
  url: string,
  tabId?: number,
  range?: ByteRange,
  externalSignal?: AbortSignal,
): Promise<Uint8Array> {
  if (externalSignal?.aborted) {
    throw new DownloadCancelledError();
  }
  const headers = range ? { Range: byteRangeHeader(range) } : undefined;
  let primaryError: unknown;
  try {
    const timed = createTimedAbortControl(MEDIA_REQUEST_TIMEOUT_MS, externalSignal);
    try {
      const res = await fetch(url, { ...(headers ? { headers } : {}), signal: timed.signal });
      if (res.ok) {
        return selectByteRangeResponse(
          new Uint8Array(await res.arrayBuffer()), res.status, res.headers.get('content-range'), range,
        );
      }
      primaryError = new Error(`Request failed (${res.status}) for ${url}`);
    } finally {
      timed.cleanup();
    }
  } catch (error) {
    if (externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }
    primaryError = error;
  }

  if (tabId !== undefined && tabId >= 0) {
    try {
      const results = await withTimeout(browser.scripting.executeScript({
        target: { tabId },
        args: [url, headers, MEDIA_REQUEST_TIMEOUT_MS],
        func: async (targetUrl: string, requestHeaders: Record<string, string> | undefined, timeoutMs: number) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const r = await fetch(targetUrl, { credentials: 'include', headers: requestHeaders, signal: controller.signal });
            if (!r.ok) return { ok: false, status: r.status, contentRange: r.headers.get('content-range') };
            const bytes = new Uint8Array(await r.arrayBuffer());
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            return { ok: true, status: r.status, contentRange: r.headers.get('content-range'), base64: btoa(binary) };
          } finally {
            clearTimeout(timer);
          }
        }
      }), MEDIA_REQUEST_TIMEOUT_MS + 1_000, 'Media request timed out.');

      if (externalSignal?.aborted) {
        throw new DownloadCancelledError();
      }
      const payload = results[0]?.result as
        | { ok: boolean; status?: number; contentRange?: string | null; base64?: string }
        | undefined;
      if (payload?.ok && payload.base64 && payload.status !== undefined) {
        const binary = atob(payload.base64);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          out[i] = binary.charCodeAt(i);
        }
        return selectByteRangeResponse(out, payload.status, payload.contentRange ?? null, range);
      }
      throw new Error(`Request failed (${payload?.status ?? 'unknown'}) for ${url}`);
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new DownloadCancelledError();
      }
      throw error instanceof Error ? error : primaryError;
    }
  }

  throw primaryError instanceof Error ? primaryError : new Error(`Request failed for ${url}`);
}

async function fetchManifestParsed(
  url: string,
  format: ManifestFormat,
  tabId?: number,
  externalSignal?: AbortSignal,
): Promise<{ rawText: string; parsed: ParsedManifest; invalidContent?: boolean } | null> {
  if (externalSignal?.aborted) {
    throw new DownloadCancelledError();
  }
  if (tabId !== undefined && url.startsWith('blob:')) {
    const storedBlob = blobManifestRegistry.get(tabId, url);
    if (storedBlob) {
      const parseBase = storedBlob.pageUrl || url;
      const parsed = parseManifest(storedBlob.rawText, parseBase, storedBlob.format);
      if (!isValidParsedManifest(storedBlob.rawText, storedBlob.format, parsed)) {
        return { rawText: storedBlob.rawText, parsed, invalidContent: true };
      }
      return { rawText: storedBlob.rawText, parsed };
    }
  }
  try {
    const timed = createTimedAbortControl(5000, externalSignal);
    let rawText: string | null = null;
    try {
      const response = await fetch(url, { signal: timed.signal });
      if (response.ok) {
        rawText = await response.text();
      }
    } finally {
      timed.cleanup();
    }

    if (externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }

    if (rawText === null && tabId !== undefined && tabId >= 0) {
      rawText = await fetchTextInTab(tabId, url);
    }

    if (externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }

    if (rawText === null) {
      return null;
    }

    const parsed = parseManifest(rawText, url, format);
    if (!isValidParsedManifest(rawText, format, parsed)) {
      return { rawText, parsed, invalidContent: true };
    }
    return { rawText, parsed };
  } catch (error) {
    if (error instanceof DownloadCancelledError || externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }
    return null;
  }
}

function captureResponseText(requestId: string, probeOnly = false): Promise<string | null> {
  if (typeof browser.webRequest.filterResponseData !== 'function') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), 4000);

    try {
      const filter = browser.webRequest.filterResponseData(requestId);
      const decoder = new TextDecoder('utf-8');
      const chunks: string[] = [];
      let totalBytes = 0;
      let exceeded = false;
      let confirmedManifest = !probeOnly;

      filter.ondata = (event) => {
        filter.write(event.data);
        if (exceeded) {
          return;
        }
        totalBytes += event.data.byteLength;
        if (totalBytes > MAX_MANIFEST_CAPTURE_BYTES) {
          exceeded = true;
          chunks.length = 0;
          return;
        }
        const piece = decoder.decode(event.data, { stream: true });
        chunks.push(piece);
        if (!confirmedManifest) {
          const leading = chunks.join('').replace(/^\uFEFF/, '').trimStart();
          if (leading.length >= 7 || totalBytes >= 2048) {
            if (couldStartWithManifest(leading)) {
              confirmedManifest = true;
            } else {
              exceeded = true;
              chunks.length = 0;
              filter.disconnect();
              finish(null);
            }
          }
        }
      };

      filter.onstop = () => {
        if (!exceeded) {
          chunks.push(decoder.decode());
        }
        filter.close();
        const text = exceeded ? null : chunks.join('');
        finish(text && text.trim().length > 0 ? text : null);
      };

      filter.onerror = () => {
        filter.disconnect();
        finish(null);
      };
    } catch {
      finish(null);
    }
  });
}

async function capturePagePreview(tabId: number): Promise<PagePreviewSnapshot | null> {
  try {
    const results = await browser.scripting.executeScript({
      target: { tabId },
      func: () => {
        const candidates: Array<{
          thumbnailUrl?: string;
          title?: string;
          duration?: number;
          sources: Array<{ url: string; height?: number }>;
          contextHint: string;
        }> = [];
        const videos = Array.from(document.querySelectorAll('video'));

        videos.sort((a, b) => {
          const aScore = (a.paused ? 0 : 10_000_000) + a.clientWidth * a.clientHeight;
          const bScore = (b.paused ? 0 : 10_000_000) + b.clientWidth * b.clientHeight;
          return bScore - aScore;
        });

        for (const video of videos.slice(0, 12)) {
          let frameDataUrl: string | undefined;
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = 192;
              canvas.height = Math.max(
                108,
                Math.round((192 * video.videoHeight) / video.videoWidth),
              );
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                frameDataUrl = canvas.toDataURL('image/jpeg', 0.72);
              }
            } catch {
              // Cross-origin video frames taint canvas; fall back to poster/DOM images.
            }
          }

          const container = video.closest(
            'article, figure, a, .mw-mmv-wrapper, .ui-dialog, [class*="video"], [class*="player"], div',
          );
          const nearbyImg = container?.querySelector('img[src]') as HTMLImageElement | null;
          const poster = video.poster || nearbyImg?.currentSrc || nearbyImg?.src || undefined;
          const title =
            video.getAttribute('title') ||
            video.getAttribute('aria-label') ||
            container?.querySelector('h1, h2, h3, .mw-mmv-title, .ui-dialog-title, [class*="title"]')
              ?.textContent?.trim() ||
            undefined;

          const duration =
            Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;

          const sourceList: Array<{ url: string; height?: number }> = [];
          const seenSrc = new Set<string>();
          for (const rawSrc of [video.currentSrc, video.src]) {
            if (rawSrc && !rawSrc.startsWith('blob:') && !seenSrc.has(rawSrc)) {
              seenSrc.add(rawSrc);
              sourceList.push({ url: rawSrc });
            }
          }
          for (const sourceEl of Array.from(video.querySelectorAll('source'))) {
            const srcUrl = sourceEl.src;
            if (!srcUrl || srcUrl.startsWith('blob:') || seenSrc.has(srcUrl)) {
              continue;
            }
            seenSrc.add(srcUrl);
            const hAttr = Number(
              sourceEl.getAttribute('data-height') || sourceEl.getAttribute('height') || 0,
            );
            sourceList.push({
              url: srcUrl,
              height: hAttr > 0 ? hAttr : undefined,
            });
          }

          const hintParts = [
            video.currentSrc,
            video.src,
            poster,
            ...sourceList.map((s) => s.url),
            container?.getAttribute('href'),
            container?.outerHTML?.slice(0, 400),
          ].filter(Boolean);

          candidates.push({
            thumbnailUrl: frameDataUrl || poster,
            title,
            duration,
            sources: sourceList,
            contextHint: hintParts.join(' '),
          });
        }

        const ogImage =
          document.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
          document.querySelector('meta[name="twitter:image"]')?.getAttribute('content') ||
          undefined;

        const primaryThumbnailUrl = candidates.find((c) => c.thumbnailUrl)?.thumbnailUrl || ogImage;
        return {
          pageTitle: document.title || '',
          primaryThumbnailUrl,
          candidates,
        };
      },
    });

    const first = results[0]?.result as PagePreviewSnapshot | undefined;
    return first ?? null;
  } catch {
    return null;
  }
}

function matchPreviewForStream(
  streamUrl: string,
  preview: PagePreviewSnapshot | null,
): {
  thumbnailUrl?: string;
  title?: string;
  duration?: number;
  siblingVariants: MediaVariant[];
} {
  if (!preview) {
    return { siblingVariants: [] };
  }

  const groupKey = deriveStreamGroupKey(streamUrl);
  const slug = extractStreamTitle(streamUrl);

  const matched =
    preview.candidates.find((c) =>
      c.sources.some((s) => s.url === streamUrl || deriveStreamGroupKey(s.url) === groupKey),
    ) ??
    (slug && slug.length >= 4
      ? preview.candidates.find((c) => c.contextHint.includes(slug))
      : undefined);

  if (matched) {
    const siblingVariants: MediaVariant[] = [];
    for (const src of matched.sources) {
      if (deriveStreamGroupKey(src.url) !== groupKey && matched.sources.every((s) => s.url !== streamUrl)) {
        continue;
      }
      const inferred = inferVariantFromUrl(src.url);
      if (!inferred.resolution && src.height) {
        const res = { width: Math.round((src.height * 16) / 9), height: src.height };
        siblingVariants.push({
          ...inferred,
          resolution: res,
          label: formatQualityLabel(res),
        });
      } else {
        siblingVariants.push(inferred);
      }
    }

    return {
      thumbnailUrl: matched.thumbnailUrl || preview.primaryThumbnailUrl,
      title: matched.title || preview.pageTitle || undefined,
      duration: matched.duration,
      siblingVariants,
    };
  }

  return {
    thumbnailUrl: preview.primaryThumbnailUrl,
    title: preview.candidates[0]?.title || preview.pageTitle || undefined,
    siblingVariants: [],
  };
}

function sortStreams(streams: DetectedStream[]): DetectedStream[] {
  return [...streams].sort((a, b) => {
    const masterDiff = Number(b.kind === 'master') - Number(a.kind === 'master');
    if (masterDiff !== 0) {
      return masterDiff;
    }
    const durDiff = (b.duration ?? 0) - (a.duration ?? 0);
    if (durDiff !== 0) {
      return durDiff;
    }
    return b.detectedAt - a.detectedAt;
  });
}

async function recordStream(
  tabId: number,
  url: string,
  format: ManifestFormat,
  mimeType: string | undefined,
  capturedText: string | null,
  reqHeaders?: CapturedRequestHeaders,
): Promise<void> {
  if (tabId < 0) {
    return;
  }

  let pageUrl = '';
  let pageTitle = '';
  try {
    const tab = await browser.tabs.get(tabId);
    pageUrl = tab.url ?? '';
    pageTitle = tab.title ?? '';
  } catch {
    // Tab may have closed before headers completed.
  }

  const effectiveHeaders: CapturedRequestHeaders | undefined =
    reqHeaders && (reqHeaders.referer || reqHeaders.origin)
      ? reqHeaders
      : pageUrl
        ? {
            referer: pageUrl,
            origin: getOrigin(pageUrl) ?? undefined,
          }
        : undefined;

  registerCdnHeaders(url, effectiveHeaders);

  const state = getTabState(tabId);
  if (state.audioUrls.has(url)) {
    return;
  }

  const claimedParentId = state.childToStreamId.get(url);
  if (claimedParentId) {
    const parent = state.streams.find((s) => s.id === claimedParentId);
    if (parent) {
      parent.lastSeenAt = Date.now();
      return;
    }
  }

  let parsed: ParsedManifest | null = null;

  if (capturedText !== null) {
    const parseBase = url.startsWith('blob:') && pageUrl ? pageUrl : url;
    const candidate = parseManifest(capturedText, parseBase, format);
    if (!isValidParsedManifest(capturedText, format, candidate)) {
      return;
    }
    parsed = candidate;
  } else {
    const fetched = await fetchManifestParsed(url, format, tabId);
    if (fetched?.invalidContent) {
      return;
    }
    if (fetched) {
      parsed = fetched.parsed;
    } else if (!hasManifestPathname(url)) {
      return;
    }
  }

  const now = Date.now();
  const groupKey = deriveStreamGroupKey(url);

  let duration = parsed && parsed.totalDuration > 0 ? parsed.totalDuration : undefined;
  let isLive: boolean | undefined = parsed?.isLive;

  if (parsed?.kind === 'master' && parsed.variants[0] && duration === undefined) {
    registerCdnHeaders(parsed.variants[0].url, effectiveHeaders);
    const sample = await fetchManifestParsed(parsed.variants[0].url, 'm3u8', tabId);
    if (sample && !sample.invalidContent) {
      if (sample.parsed.totalDuration > 0) {
        duration = sample.parsed.totalDuration;
      }
      isLive = sample.parsed.isLive;
    }
  }

  if (parsed?.kind === 'master') {
    for (const variant of parsed.variants) {
      registerCdnHeaders(variant.url, effectiveHeaders);
    }
    for (const audio of parsed.audioRenditions) {
      registerCdnHeaders(audio.url, effectiveHeaders);
    }
  } else if (parsed) {
    for (const segment of parsed.segments) {
      state.segmentUrls.add(segment.url);
      registerCdnHeaders(segment.url, effectiveHeaders);
      if (segment.initSegmentUrl) {
        state.segmentUrls.add(segment.initSegmentUrl);
        registerCdnHeaders(segment.initSegmentUrl, effectiveHeaders);
      }
    }
  }

  const incomingVariants =
    parsed && parsed.variants.length > 0 ? parsed.variants : [inferVariantFromUrl(url)];

  let target = state.streams.find((s) => s.groupKey === groupKey);

  if (!target && parsed?.kind === 'master') {
    const childUrls = new Set(parsed.variants.map((v) => v.url));
    target = state.streams.find(
      (s) => childUrls.has(s.url) || s.variants.some((v) => childUrls.has(v.url)),
    );
  }

  if (target) {
    target.lastSeenAt = now;
    target.variants = mergeVariants(target.variants, incomingVariants);
    target.duration = target.duration ?? duration;
    target.isLive = target.isLive ?? isLive;

    if (parsed?.kind === 'master') {
      target.kind = 'master';
      target.masterUrl = url;
      target.url = url;
      target.audioRenditions = parsed.audioRenditions;

      const childUrlSet = new Set(parsed.variants.map((v) => v.url));
      const audioUrlSet = new Set(parsed.audioRenditions.map((a) => a.url));
      state.streams = state.streams.filter((other) => {
        if (other.id === target?.id) {
          return true;
        }
        if (childUrlSet.has(other.url) || audioUrlSet.has(other.url) || other.groupKey === groupKey) {
          target!.variants = mergeVariants(target!.variants, other.variants);
          target!.duration = target!.duration ?? other.duration;
          target!.thumbnailUrl = target!.thumbnailUrl ?? other.thumbnailUrl;
          return false;
        }
        return true;
      });

      for (const variant of parsed.variants) {
        state.childToStreamId.set(variant.url, target.id);
      }
      for (const audio of parsed.audioRenditions) {
        state.audioUrls.add(audio.url);
      }
    } else {
      state.childToStreamId.set(url, target.id);
    }

    if (!target.thumbnailUrl) {
      const preview = await capturePagePreview(tabId);
      const matched = matchPreviewForStream(target.url, preview);
      target.thumbnailUrl = matched.thumbnailUrl;
      if (matched.title) {
        target.title = matched.title;
      }
    }

    state.streams = sortStreams(state.streams);
    updateBadge(tabId, true);
    return;
  }

  const preview = await capturePagePreview(tabId);
  const matched = matchPreviewForStream(url, preview);

  const stream: DetectedStream = {
    id: crypto.randomUUID(),
    tabId,
    groupKey,
    url,
    masterUrl: parsed?.kind === 'master' ? url : undefined,
    pageUrl,
    pageTitle,
    title: matched.title || extractStreamTitle(url, pageTitle),
    thumbnailUrl: matched.thumbnailUrl,
    protocol: protocolForFormat(format),
    format,
    kind: parsed?.kind ?? (format === 'mpd' ? 'mpd' : 'media'),
    duration,
    isLive,
    variants: mergeVariants([], incomingVariants),
    audioRenditions: parsed?.audioRenditions ?? [],
    detectedAt: now,
    lastSeenAt: now,
    mimeType,
  };

  if (parsed?.kind === 'master') {
    const childUrlSet = new Set(parsed.variants.map((v) => v.url));
    const audioUrlSet = new Set(parsed.audioRenditions.map((a) => a.url));

    state.streams = state.streams.filter((other) => {
      if (childUrlSet.has(other.url) || audioUrlSet.has(other.url) || other.groupKey === groupKey) {
        stream.variants = mergeVariants(stream.variants, other.variants);
        stream.duration = stream.duration ?? other.duration;
        stream.thumbnailUrl = stream.thumbnailUrl ?? other.thumbnailUrl;
        return false;
      }
      return true;
    });

    for (const variant of parsed.variants) {
      state.childToStreamId.set(variant.url, stream.id);
    }
    for (const audio of parsed.audioRenditions) {
      state.audioUrls.add(audio.url);
    }
  } else {
    state.childToStreamId.set(url, stream.id);
  }

  state.streams = sortStreams([stream, ...state.streams]);
  updateBadge(tabId, true);
}

async function recordDirectMedia(
  tabId: number,
  url: string,
  format: ManifestFormat,
  mimeType: string | undefined,
  totalBytes: number | undefined,
  reqHeaders?: CapturedRequestHeaders,
): Promise<void> {
  if (tabId < 0) {
    return;
  }
  if (totalBytes !== undefined && totalBytes < currentPreferences.minDirectMediaKb * 1024) {
    return;
  }

  const state = getTabState(tabId);
  if (state.segmentUrls.has(url)) {
    return;
  }

  let pageUrl = '';
  let pageTitle = '';
  try {
    const tab = await browser.tabs.get(tabId);
    pageUrl = tab.url ?? '';
    pageTitle = tab.title ?? '';
  } catch {
    // Tab may have closed before headers completed.
  }

  const effectiveHeaders: CapturedRequestHeaders | undefined =
    reqHeaders && (reqHeaders.referer || reqHeaders.origin)
      ? reqHeaders
      : pageUrl
        ? {
            referer: pageUrl,
            origin: getOrigin(pageUrl) ?? undefined,
          }
        : undefined;

  registerCdnHeaders(url, effectiveHeaders);

  const now = Date.now();
  const groupKey = deriveStreamGroupKey(url);
  const preview = await capturePagePreview(tabId);
  const matched = matchPreviewForStream(url, preview);

  const inferredSelf = inferVariantFromUrl(url);
  const incomingVariants = mergeVariants([inferredSelf], matched.siblingVariants);

  const existing = state.streams.find(
    (s) => s.groupKey === groupKey || s.variants.some((v) => v.url === url),
  );

  if (existing) {
    existing.lastSeenAt = now;
    existing.variants = mergeVariants(existing.variants, incomingVariants);
    existing.duration = existing.duration ?? matched.duration;
    existing.thumbnailUrl = existing.thumbnailUrl ?? matched.thumbnailUrl;
    if (matched.title && (!existing.title || existing.title === existing.pageTitle)) {
      existing.title = matched.title;
    }
    state.streams = sortStreams(state.streams);
    updateBadge(tabId, true);
    return;
  }

  const stream: DetectedStream = {
    id: crypto.randomUUID(),
    tabId,
    groupKey,
    url,
    pageUrl,
    pageTitle,
    title: matched.title || extractStreamTitle(url, pageTitle),
    thumbnailUrl: matched.thumbnailUrl,
    protocol: 'direct',
    format,
    kind: 'direct',
    duration: matched.duration,
    isLive: false,
    variants: incomingVariants,
    audioRenditions: [],
    detectedAt: now,
    lastSeenAt: now,
    mimeType,
    contentLength: totalBytes,
  };

  state.streams = sortStreams([stream, ...state.streams]);
  updateBadge(tabId, true);
}

function findStreamById(streamId: string): DetectedStream | undefined {
  for (const state of tabStates.values()) {
    const match = state.streams.find((s) => s.id === streamId);
    if (match) {
      return match;
    }
  }
  return undefined;
}

function emitProgress(progress: DownloadProgress): void {
  if (
    progress.phase === 'completed' ||
    progress.phase === 'failed' ||
    progress.phase === 'cancelled'
  ) {
    activeStreamDownloads.delete(progress.jobId);
  } else {
    const existing = activeStreamDownloads.get(progress.jobId);
    if (existing) {
      existing.latestProgress = progress;
    }
  }
  const msg: ExtensionMessage = { type: 'DOWNLOAD_PROGRESS', progress };
  void browser.runtime.sendMessage(msg).catch(() => {
    // Popup may be closed while background download continues.
  });
}

function revokeTabStreamPreviews(tabId: number): void {
  for (const [streamId, entry] of streamPreviewCache.entries()) {
    if (entry.tabId === tabId) {
      URL.revokeObjectURL(entry.url);
      streamPreviewCache.delete(streamId);
    }
  }
}

function abortTabStreamDownloads(tabId: number): void {
  for (const active of activeStreamDownloads.values()) {
    if (active.tabId === tabId) {
      active.controller.abort();
      activeStreamDownloads.delete(active.jobId);
    }
  }
  revokeTabStreamPreviews(tabId);
}

function ensureFallbackCdnHeaders(stream: DetectedStream): void {
  if (!stream.pageUrl) return;
  const fallbackHeaders: CapturedRequestHeaders = {
    referer: stream.pageUrl,
    origin: getOrigin(stream.pageUrl) ?? undefined,
  };
  const streamOrigin = getOrigin(stream.url);
  if (streamOrigin && !cdnHeaderOverrides.has(streamOrigin)) {
    cdnHeaderOverrides.set(streamOrigin, fallbackHeaders);
  }
}

function selectAudioRendition(
  stream: DetectedStream,
  variantUrl: string,
  requestedAudioGroupId?: string,
): AudioRendition | undefined {
  if (stream.audioRenditions.length === 0) {
    return undefined;
  }

  if (requestedAudioGroupId) {
    const byId = stream.audioRenditions.find(
      (a) => a.url === requestedAudioGroupId || a.groupId === requestedAudioGroupId,
    );
    if (byId) {
      return byId;
    }
  }

  const matchedVariant = stream.variants.find((v) => v.url === variantUrl);
  if (matchedVariant?.audioGroupId) {
    const groupMatches = stream.audioRenditions.filter(
      (a) => a.groupId === matchedVariant.audioGroupId,
    );
    const defaultInGroup = groupMatches.find((a) => a.isDefault) ?? groupMatches[0];
    if (defaultInGroup) {
      return defaultInGroup;
    }
  }

  return stream.audioRenditions.find((a) => a.isDefault) ?? stream.audioRenditions[0];
}

async function* prependFirstChunk(
  first: Uint8Array,
  rest: AsyncGenerator<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield first;
  yield* rest;
}

async function takeFirstChunkWithContainer(
  generator: AsyncGenerator<Uint8Array>,
  initSegment: Uint8Array | undefined,
): Promise<{
  stream: AsyncGenerator<Uint8Array>;
  container: 'mp4' | 'ts';
}> {
  const first = await generator.next();
  if (first.done) {
    throw new Error('No downloadable media segments were returned.');
  }
  return {
    stream: prependFirstChunk(first.value, generator),
    container: detectSegmentContainer(initSegment ?? first.value, Boolean(initSegment)),
  };
}

function createRefreshPlaylistFn(
  manifestUrl: string,
  format: ManifestFormat,
  tabId: number,
  externalSignal?: AbortSignal,
): () => Promise<ParsedManifest['segments'] | null> {
  return async () => {
    const refreshed = await fetchManifestParsed(manifestUrl, format, tabId, externalSignal);
    if (!refreshed || refreshed.invalidContent || refreshed.parsed.segments.length === 0) {
      return null;
    }
    return refreshed.parsed.segments;
  };
}

async function downloadStream(
  stream: DetectedStream,
  variantUrl?: string,
  audioGroupId?: string,
  filename?: string,
  existingJobId?: string,
  externalSignal?: AbortSignal,
): Promise<void> {
  const jobId = existingJobId ?? crypto.randomUUID();
  if (externalSignal?.aborted) {
    throw new DownloadCancelledError();
  }
  emitProgress({
    jobId,
    streamId: stream.id,
    phase: 'fetching',
    completedSegments: 0,
    totalSegments: 0,
    bytesLoaded: 0,
    percent: 0,
  });

  ensureFallbackCdnHeaders(stream);

  const targetUrl = variantUrl ?? stream.variants[0]?.url ?? stream.url;

  if (stream.protocol === 'direct') {
    emitProgress({
      jobId,
      streamId: stream.id,
      phase: 'saving',
      completedSegments: 1,
      totalSegments: 1,
      bytesLoaded: stream.contentLength ?? 0,
      percent: 90,
    });

    const ext = stream.format || 'mp4';
    const safeBase = (filename || stream.title || stream.pageTitle || 'unfoxy-video')
      .replace(/\.(mp4|webm|m4v|mov|ogv)$/i, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const targetName = `${safeBase || 'unfoxy-video'}.${ext}`;

    if (externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }
    await browser.downloads.download({
      url: targetUrl,
      filename: targetName,
      saveAs: currentPreferences.promptSaveAs,
    });

    emitProgress({
      jobId,
      streamId: stream.id,
      phase: 'completed',
      completedSegments: 1,
      totalSegments: 1,
      bytesLoaded: stream.contentLength ?? 0,
      percent: 100,
    });
    return;
  }

  const manifestFetched = await fetchManifestParsed(targetUrl, stream.format, stream.tabId, externalSignal);
  if (!manifestFetched || manifestFetched.invalidContent) {
    throw new Error('Failed to fetch manifest');
  }
  let videoParsed = manifestFetched.parsed;
  let videoManifestUrl = targetUrl;

  if (videoParsed.kind === 'master' && videoParsed.variants[0]) {
    videoManifestUrl = videoParsed.variants[0].url;
    const variantFetched = await fetchManifestParsed(
      videoManifestUrl,
      'm3u8',
      stream.tabId,
      externalSignal,
    );
    if (!variantFetched || variantFetched.invalidContent) {
      throw new Error('Failed to fetch variant playlist');
    }
    videoParsed = variantFetched.parsed;
  }

  if (videoParsed.segments.length === 0) {
    throw new Error('No downloadable video segments found in manifest.');
  }

  const audioRendition = selectAudioRendition(stream, targetUrl, audioGroupId);
  let audioParsed: ParsedManifest | null = null;
  if (audioRendition?.url) {
    const fetchedAudio = await fetchManifestParsed(audioRendition.url, 'm3u8', stream.tabId, externalSignal);
    if (fetchedAudio && !fetchedAudio.invalidContent && fetchedAudio.parsed.segments.length > 0) {
      audioParsed = fetchedAudio.parsed;
    }
  }

  const totalSegments =
    videoParsed.segments.length + (audioParsed?.segments.length ?? 0);
  let completedSegments = 0;
  let bytesLoaded = 0;

  const ignoreOptionalInitFailure = (err: unknown) => {
    if (err instanceof DownloadCancelledError || externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }
    return undefined;
  };

  const initVideoUrl = videoParsed.segments[0]?.initSegmentUrl;
  const initVideoRange = videoParsed.segments[0]?.initSegmentByteRange;
  let initVideo: Uint8Array | undefined;
  if (initVideoUrl) {
    initVideo = await fetchBytesWithTabFallback(initVideoUrl, stream.tabId, initVideoRange, externalSignal)
      .catch(ignoreOptionalInitFailure);
    bytesLoaded += initVideo?.byteLength ?? 0;
  }

  const initAudioUrl = audioParsed?.segments[0]?.initSegmentUrl;
  const initAudioRange = audioParsed?.segments[0]?.initSegmentByteRange;
  let initAudio: Uint8Array | undefined;
  if (initAudioUrl) {
    initAudio = await fetchBytesWithTabFallback(initAudioUrl, stream.tabId, initAudioRange, externalSignal)
      .catch(ignoreOptionalInitFailure);
    bytesLoaded += initAudio?.byteLength ?? 0;
  }

  const reportFetchProgress = (chunkBytes: number) => {
    completedSegments += 1;
    bytesLoaded += chunkBytes;
    emitProgress({
      jobId,
      streamId: stream.id,
      phase: 'fetching',
      completedSegments,
      totalSegments,
      bytesLoaded,
      percent: Math.round((completedSegments / totalSegments) * 80),
    });
  };

  const rawVideoGenerator = fetchSegmentsWithTokenRefresh({
    segments: videoParsed.segments,
    tabId: stream.tabId,
    fetchBytes: fetchBytesWithTabFallback,
    refreshPlaylist: createRefreshPlaylistFn(videoManifestUrl, stream.format, stream.tabId, externalSignal),
    onSegment: reportFetchProgress,
    signal: externalSignal,
  });

  const rawAudioGenerator =
    audioParsed && audioRendition?.url
      ? fetchSegmentsWithTokenRefresh({
          segments: audioParsed.segments,
          tabId: stream.tabId,
          fetchBytes: fetchBytesWithTabFallback,
          refreshPlaylist: createRefreshPlaylistFn(audioRendition.url, 'm3u8', stream.tabId, externalSignal),
          onSegment: reportFetchProgress,
          signal: externalSignal,
        })
      : undefined;

  let muxResult;
  try {
    const preparedVideo = await takeFirstChunkWithContainer(rawVideoGenerator, initVideo);
    const preparedAudio = rawAudioGenerator
      ? await takeFirstChunkWithContainer(rawAudioGenerator, initAudio)
      : undefined;
    const selectedMuxer = getSelectedMuxer();
    muxResult = await selectedMuxer.muxSegments(
      {
        initVideo,
        videoSegments: preparedVideo.stream,
        initAudio,
        audioSegments: preparedAudio?.stream,
        videoContainer: preparedVideo.container,
        audioContainer: preparedAudio?.container ?? (initAudio ? 'mp4' : 'ts'),
        outputFormat: 'mp4',
      },
      (muxPercent) => {
        if (externalSignal?.aborted) {
          return;
        }
        emitProgress({
          jobId,
          streamId: stream.id,
          phase: 'muxing',
          completedSegments: totalSegments,
          totalSegments,
          bytesLoaded,
          percent: 82 + Math.round((muxPercent / 100) * 15),
        });
      },
    );
  } catch (err) {
    if (err instanceof DownloadCancelledError || externalSignal?.aborted) {
      throw new DownloadCancelledError();
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not create the requested MP4 output: ${reason}`);
  }

  if (externalSignal?.aborted) {
    throw new DownloadCancelledError();
  }

  emitProgress({
    jobId,
    streamId: stream.id,
    phase: 'saving',
    completedSegments: totalSegments,
    totalSegments,
    bytesLoaded,
    percent: 98,
  });

  const ext = muxResult.mimeType === 'video/mp2t' ? 'ts' : 'mp4';
  const downloadResource = await createBlobDownloadResource(muxResult.blob);
  const safeBase = (filename || stream.title || stream.pageTitle || 'unfoxy-video')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const targetName = `${safeBase || 'unfoxy-video'}.${ext}`;

  let downloadId: number;
  try {
    downloadId = await browser.downloads.download({
      url: downloadResource.url,
      filename: targetName,
      saveAs: currentPreferences.promptSaveAs,
    });
  } catch (error) {
    downloadResource.release();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Firefox could not save ${targetName} (${muxResult.mimeType}, ${muxResult.byteLength} bytes): ${detail}`);
  }
  releaseDownloadResourceWhenComplete(downloadId, downloadResource);

  emitProgress({
    jobId,
    streamId: stream.id,
    phase: 'completed',
    completedSegments: totalSegments,
    totalSegments,
    bytesLoaded,
    percent: 100,
  });
}

function hasUnsupportedEncryption(rawText: string): boolean {
  return /#EXT-X-KEY:(?!METHOD=NONE\b)/i.test(rawText);
}

function getStreamPreview(stream: DetectedStream): Promise<string | null> {
  if (stream.protocol === 'direct') {
    return Promise.resolve(stream.url);
  }

  const cached = streamPreviewCache.get(stream.id);
  if (cached) {
    return Promise.resolve(cached.url);
  }

  const existingTask = inFlightStreamPreviews.get(stream.id);
  if (existingTask) {
    return existingTask;
  }

  const task = buildStreamPreview(stream).finally(() => {
    if (inFlightStreamPreviews.get(stream.id) === task) {
      inFlightStreamPreviews.delete(stream.id);
    }
  });
  inFlightStreamPreviews.set(stream.id, task);
  return task;
}

async function buildStreamPreview(stream: DetectedStream): Promise<string | null> {
  ensureFallbackCdnHeaders(stream);

  const candidateUrl = selectPreviewVariantUrl(stream.variants, stream.url);
  const manifestFetched = await fetchManifestParsed(candidateUrl, stream.format, stream.tabId);
  if (!manifestFetched || manifestFetched.invalidContent || hasUnsupportedEncryption(manifestFetched.rawText)) {
    return null;
  }

  let videoParsed = manifestFetched.parsed;
  if (videoParsed.kind === 'master' && videoParsed.variants.length > 0) {
    const lowestVariantUrl = selectPreviewVariantUrl(videoParsed.variants, videoParsed.variants[0]!.url);
    const variantFetched = await fetchManifestParsed(lowestVariantUrl, 'm3u8', stream.tabId);
    if (!variantFetched || variantFetched.invalidContent || hasUnsupportedEncryption(variantFetched.rawText)) {
      return null;
    }
    videoParsed = variantFetched.parsed;
  }

  const previewSegments = selectPreviewSegments(videoParsed.segments, videoParsed.isLive);
  if (previewSegments.length === 0) {
    return null;
  }

  const initVideoUrl = previewSegments[0]?.initSegmentUrl;
  const initVideoRange = previewSegments[0]?.initSegmentByteRange;
  let initVideo: Uint8Array | undefined;
  if (initVideoUrl) {
    initVideo = await fetchBytesWithTabFallback(initVideoUrl, stream.tabId, initVideoRange).catch(() => undefined);
  }

  // Avoid queuing a hover preview behind an active ffmpeg.wasm download.
  if (activeStreamDownloads.size > 0) {
    return null;
  }

  const segmentChunks: Uint8Array[] = [];
  let totalBytes = initVideo?.byteLength ?? 0;
  for (const segment of previewSegments) {
    const chunk = await fetchBytesWithTabFallback(segment.url, stream.tabId, segment.byteRange);
    totalBytes += chunk.byteLength;
    if (totalBytes > MAX_STREAM_PREVIEW_BYTES && segmentChunks.length > 0) {
      break;
    }
    segmentChunks.push(chunk);
  }

  if (segmentChunks.length === 0) {
    return null;
  }

  const muxResult = await getFfmpegMuxer().muxSegments({
    initVideo,
    videoSegments: segmentChunks,
    videoContainer: detectSegmentContainer(initVideo ?? segmentChunks[0], Boolean(initVideo)),
    outputFormat: 'mp4',
  });

  if (muxResult.byteLength === 0) {
    return null;
  }

  const previewUrl = URL.createObjectURL(muxResult.blob);
  while (streamPreviewCache.size >= MAX_STREAM_PREVIEW_CACHE) {
    const oldestKey = streamPreviewCache.keys().next().value;
    if (!oldestKey) break;
    const evicted = streamPreviewCache.get(oldestKey);
    if (evicted) URL.revokeObjectURL(evicted.url);
    streamPreviewCache.delete(oldestKey);
  }
  streamPreviewCache.set(stream.id, { url: previewUrl, tabId: stream.tabId });
  return previewUrl;
}

async function refreshMissingThumbnails(tabId: number): Promise<DetectedStream[]> {
  const state = tabStates.get(tabId);
  if (!state) {
    return [];
  }

  await Promise.race([
    state.queue,
    new Promise<void>((resolve) => setTimeout(resolve, 250)),
  ]);

  if (state.streams.length === 0) {
    return [];
  }

  if (
    state.streams.some(
      (s) => !s.thumbnailUrl || (s.protocol === 'direct' && s.duration === undefined),
    )
  ) {
    const preview = await capturePagePreview(tabId);
    for (const stream of state.streams) {
      const matched = matchPreviewForStream(stream.url, preview);
      if (!stream.thumbnailUrl) {
        stream.thumbnailUrl = matched.thumbnailUrl;
      }
      if (stream.duration === undefined && matched.duration !== undefined) {
        stream.duration = matched.duration;
      }
      if (matched.siblingVariants.length > 0) {
        stream.variants = mergeVariants(stream.variants, matched.siblingVariants);
      }
      if ((!stream.title || stream.title === stream.pageTitle) && matched.title) {
        stream.title = matched.title;
      }
    }
  }

  return state.streams;
}

browser.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId >= 0 && hasManifestPathname(details.url)) {
      pendingCaptures.set(details.requestId, captureResponseText(details.requestId));
    }
    return undefined;
  },
  { urls: ['<all_urls>'] },
  ['blocking'],
);

browser.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const extractionHeaders = withExtractionRequestHeaders(
      details.originUrl,
      details.url,
      details.requestHeaders ?? [],
      browser.runtime.getURL(''),
      extractionController.refererForRequest(details.originUrl, details.url),
    );

    if (details.tabId >= 0 && !extractionHeaders) {
      const headers = details.requestHeaders ?? [];
      const referer = headers.find((h) => h.name.toLowerCase() === 'referer')?.value;
      const origin = headers.find((h) => h.name.toLowerCase() === 'origin')?.value;
      if (referer || origin) {
        pendingRequestHeaders.set(details.requestId, { referer, origin });
      }
      return undefined;
    }

    const targetOrigin = getOrigin(details.url);
    const override = targetOrigin ? cdnHeaderOverrides.get(targetOrigin) : undefined;
    if (!override) {
      return extractionHeaders ? { requestHeaders: extractionHeaders } : undefined;
    }

    const updatedHeaders = (extractionHeaders ?? details.requestHeaders ?? []).filter((h) => {
      const name = h.name.toLowerCase();
      return name !== 'origin' && name !== 'referer';
    });

    if (override.origin) {
      updatedHeaders.push({ name: 'Origin', value: override.origin });
    }
    if (override.referer && !extractionHeaders) {
      updatedHeaders.push({ name: 'Referer', value: override.referer });
    } else if (extractionHeaders) {
      const sourceReferer = extractionHeaders.find((header) => header.name.toLowerCase() === 'referer');
      if (sourceReferer) updatedHeaders.push(sourceReferer);
    }

    return { requestHeaders: updatedHeaders };
  },
  { urls: ['<all_urls>'] },
  ['blocking', 'requestHeaders'],
);

browser.webRequest.onHeadersReceived.addListener(
  (details) => {
    const reqHeaders = pendingRequestHeaders.get(details.requestId);
    pendingRequestHeaders.delete(details.requestId);
    const preCapture = pendingCaptures.get(details.requestId);
    pendingCaptures.delete(details.requestId);

    if (details.tabId < 0 || details.statusCode < 200 || details.statusCode >= 400) {
      return undefined;
    }

    const contentTypeHeader = details.responseHeaders?.find(
      (header) => header.name.toLowerCase() === 'content-type',
    );
    const knownSegmentUrls = tabStates.get(details.tabId)?.segmentUrls;
    const classified = classifyMediaCandidate({
      url: details.url,
      mimeType: contentTypeHeader?.value,
      knownSegmentUrls,
    });
    if (classified.kind === 'direct') {
      const totalBytes = extractTotalBytes(details.statusCode, details.responseHeaders);
      enqueueOrDeferStreamTask(details.tabId, 'direct', `direct:${details.url}`, () =>
        recordDirectMedia(
          details.tabId,
          details.url,
          classified.format,
          contentTypeHeader?.value,
          totalBytes,
          reqHeaders,
        ),
      );
    } else if (classified.kind === 'manifest') {
      const capturePromise =
        preCapture ??
        (details.statusCode === 304
          ? Promise.resolve(null)
          : captureResponseText(details.requestId));

      void capturePromise.then((capturedText) => {
        enqueueOrDeferStreamTask(details.tabId, 'manifest', `manifest:${details.url}`, () =>
          recordStream(
            details.tabId,
            details.url,
            classified.format,
            contentTypeHeader?.value,
            capturedText,
            reqHeaders,
          ),
        );
      });
    } else if (classified.reason === 'fragment-url') {
      deferredCaptureQueue.markFragmentSeen(details.tabId);
    } else if (
      classified.reason === 'unsupported' &&
      details.statusCode !== 304 &&
      shouldProbeResponseForManifest({
        url: details.url,
        mimeType: contentTypeHeader?.value,
        contentLength: extractTotalBytes(details.statusCode, details.responseHeaders),
        requestType: details.type,
      })
    ) {
      void captureResponseText(details.requestId, true).then((capturedText) => {
        if (!capturedText) return;
        const sniffedFormat = sniffManifestFormat(capturedText);
        if (!sniffedFormat) return;
        enqueueOrDeferStreamTask(details.tabId, 'manifest', `manifest:${details.url}`, () =>
          recordStream(
            details.tabId,
            details.url,
            sniffedFormat,
            contentTypeHeader?.value,
            capturedText,
            reqHeaders,
          ),
        );
      });
    }
    return undefined;
  },
  { urls: ['<all_urls>'] },
  ['blocking', 'responseHeaders'],
);

browser.webRequest.onBeforeRedirect.addListener(
  (details) => {
    pendingRequestHeaders.delete(details.requestId);
    pendingCaptures.delete(details.requestId);
  },
  { urls: ['<all_urls>'] },
);

browser.webRequest.onErrorOccurred.addListener(
  (details) => {
    pendingRequestHeaders.delete(details.requestId);
    pendingCaptures.delete(details.requestId);
  },
  { urls: ['<all_urls>'] },
);

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    const state = tabStates.get(tabId);
    if (!state?.lastPageUrl || state.lastPageUrl !== changeInfo.url) {
      tabStates.delete(tabId);
      abortTabStreamDownloads(tabId);
      blobManifestRegistry.clearTab(tabId);
      extractionController.clearTab(tabId);
    }
    deferredCaptureQueue.clearTab(tabId);
    tabNotifications.removeTab(tabId);
    updateBadge(tabId);
    getTabState(tabId).lastPageUrl = changeInfo.url;
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
  abortTabStreamDownloads(tabId);
  blobManifestRegistry.clearTab(tabId);
  extractionController.clearTab(tabId);
  deferredCaptureQueue.clearTab(tabId);
  tabNotifications.removeTab(tabId);
});

browser.runtime.onMessage.addListener((rawMessage: unknown, sender) => {
  const message = rawMessage as ExtensionMessage;

  switch (message.type) {
    case 'PING':
      return Promise.resolve({ ok: true });
    case 'POPUP_OPEN':
      tabNotifications.popupOpened(message.tabId);
      updateBadge(message.tabId);
      return Promise.resolve({ ok: true });
    case 'POPUP_CLOSED':
      tabNotifications.popupClosed(message.tabId);
      deferredCaptureQueue.disable(message.tabId);
      return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: true });
    case 'GET_STREAMS':
      tabNotifications.popupOpened(message.tabId);
      updateBadge(message.tabId);
      return enableStreamCapture(message.tabId).then(() => refreshMissingThumbnails(message.tabId)).then(
        (streams) => {
          const activeDownloads = [...activeStreamDownloads.values()]
            .filter((entry) => entry.tabId === message.tabId)
            .map((entry) => entry.latestProgress);
          return ({
            type: 'STREAMS_LIST',
            tabId: message.tabId,
            streams,
            ...(activeDownloads.length > 0 ? { activeDownloads } : {}),
          }) satisfies ExtensionMessage;
        },
      );
    case 'GET_PAGE_PREVIEW':
      return capturePagePreview(message.tabId).then((preview) => ({
        type: 'PAGE_PREVIEW',
        tabId: message.tabId,
        pageTitle: preview?.pageTitle ?? '',
        thumbnailUrl: preview?.primaryThumbnailUrl,
      }) satisfies ExtensionMessage);
    case 'GET_EXTRACTION_ACTIVITY':
      return browser.tabs.get(message.tabId).then(
        (tab) => extractionController.getActiveDownload(message.tabId, tab.url),
        () => extractionController.getActiveDownload(message.tabId),
      );
    case 'EXTRACTION_READY_SEEN':
      tabNotifications.extractionSeen(message.tabId);
      updateBadge(message.tabId);
      return Promise.resolve({ ok: true });
    case 'CLEAR_TAB_STREAMS':
      tabStates.delete(message.tabId);
      abortTabStreamDownloads(message.tabId);
      blobManifestRegistry.clearTab(message.tabId);
      extractionController.clearTab(message.tabId);
      tabNotifications.clearStreams(message.tabId);
      updateBadge(message.tabId);
      return Promise.resolve({ ok: true });
    case 'CLEAR_ALL_STREAMS': {
      for (const tabId of [...tabStates.keys()]) {
        tabStates.delete(tabId);
        abortTabStreamDownloads(tabId);
        blobManifestRegistry.clearTab(tabId);
        extractionController.clearTab(tabId);
        tabNotifications.clearStreams(tabId);
        updateBadge(tabId);
      }
      return Promise.resolve({ ok: true });
    }
    case 'PREFERENCES_UPDATED':
      applyPreferences(normalizePreferences(message.preferences));
      return Promise.resolve({ ok: true });
    case 'REGISTER_BLOB_MANIFEST': {
      if (!currentPreferences.enableBlobHook) {
        return Promise.resolve({ ok: false });
      }
      const tabId = sender.tab?.id;
      if (tabId === undefined || tabId < 0 || !message.blobUrl.startsWith('blob:')) {
        return Promise.resolve({ ok: false });
      }
      const format = sniffManifestFormat(message.rawText);
      if (!format) {
        return Promise.resolve({ ok: false });
      }
      blobManifestRegistry.set(tabId, {
        blobUrl: message.blobUrl,
        pageUrl: message.pageUrl,
        format,
        rawText: message.rawText,
        createdAt: Date.now(),
      });
      enqueueOrDeferStreamTask(tabId, 'manifest', `manifest:${message.blobUrl}`, () =>
        recordStream(tabId, message.blobUrl, format, undefined, message.rawText, {
          referer: message.pageUrl,
          origin: getOrigin(message.pageUrl) ?? undefined,
        }),
      );
      return Promise.resolve({ ok: true });
    }
    case 'START_DOWNLOAD': {
      const stream = findStreamById(message.streamId);
      if (!stream) {
        return Promise.resolve({ ok: false, error: 'Stream not found' });
      }
      const existing = [...activeStreamDownloads.values()].find((entry) => entry.streamId === stream.id);
      if (existing) {
        return Promise.resolve({ ok: true, jobId: existing.jobId });
      }
      const jobId = crypto.randomUUID();
      const controller = new AbortController();
      const initialProgress: DownloadProgress = {
        jobId,
        streamId: stream.id,
        phase: 'fetching',
        completedSegments: 0,
        totalSegments: 0,
        bytesLoaded: 0,
        percent: 0,
      };
      activeStreamDownloads.set(jobId, {
        jobId,
        streamId: stream.id,
        tabId: stream.tabId,
        controller,
        latestProgress: initialProgress,
      });
      const chosenUrl =
        message.variantUrl ??
        stream.variants.find((v) => v.id === message.variantId)?.url ??
        stream.variants[0]?.url;
      void downloadStream(stream, chosenUrl, message.audioGroupId, message.filename, jobId, controller.signal).catch(
        (error: unknown) => {
          if (controller.signal.aborted || error instanceof DownloadCancelledError) {
            if (activeStreamDownloads.has(jobId)) {
              emitProgress({
                jobId,
                streamId: stream.id,
                phase: 'cancelled',
                completedSegments: 0,
                totalSegments: 0,
                bytesLoaded: 0,
                percent: 0,
              });
            }
            return;
          }
          emitProgress({
            jobId,
            streamId: stream.id,
            phase: 'failed',
            completedSegments: 0,
            totalSegments: 0,
            bytesLoaded: 0,
            percent: 0,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
      return Promise.resolve({ ok: true, jobId });
    }
    case 'CANCEL_DOWNLOAD': {
      const active =
        activeStreamDownloads.get(message.jobId) ??
        [...activeStreamDownloads.values()].find((entry) => entry.streamId === message.jobId);
      if (!active) {
        return Promise.resolve({ ok: false });
      }
      active.controller.abort();
      emitProgress({
        ...active.latestProgress,
        phase: 'cancelled',
      });
      return Promise.resolve({ ok: true });
    }
    case 'EXTRACT_PAGE': {
      if (!currentPreferences.enableExperimentalExtractor) {
        return Promise.resolve({
          type: 'EXTRACT_PAGE_RESULT', requestId: message.requestId, ok: false,
          errorCode: 'engine-unavailable',
          errorRetryable: false,
          error: 'Experimental site extraction is disabled in Unfoxy Settings.',
        } satisfies ExtensionMessage);
      }
      const tabId = message.tabId ?? sender.tab?.id;
      if (tabId === undefined) {
        return Promise.resolve({
          type: 'EXTRACT_PAGE_RESULT', requestId: message.requestId, ok: false,
          error: 'The source tab could not be identified.',
        } satisfies ExtensionMessage);
      }
      return extractionController.inspect(
        message.requestId,
        tabId,
        message.output,
        message.useBrowserCookies,
      ).then((result) => {
        if (result.type === 'EXTRACT_PAGE_RESULT' && result.ok && (result.formats?.length ?? 0) > 0) {
          tabNotifications.extractionReady(tabId);
          updateBadge(tabId);
        }
        return result;
      });
    }
    case 'RELEASE_EXTRACTION':
      return extractionController.release(message.requestId, message.reason === 'popup-closed');
    case 'CANCEL_EXTRACTION':
      return Promise.resolve(extractionController.cancel(message.requestId));
    case 'PREVIEW_START':
      return Promise.resolve(extractionController.startPreview(message.requestId, message.tabId));
    case 'PREVIEW_STOP':
      return Promise.resolve(extractionController.stopPreview(message.requestId, message.tabId));
    case 'GET_STREAM_PREVIEW': {
      const stream = findStreamById(message.streamId);
      if (!stream) {
        return Promise.resolve({ ok: false });
      }
      return getStreamPreview(stream).then(
        (previewUrl) => (previewUrl ? { ok: true, previewUrl } : { ok: false }),
        () => ({ ok: false }),
      );
    }
    case 'DOWNLOAD_EXTRACTED': {
      const tabId = message.tabId ?? sender.tab?.id;
      if (tabId === undefined) {
        return Promise.resolve({
          type: 'DOWNLOAD_EXTRACTED_RESULT', requestId: message.requestId, ok: false,
          error: 'The source tab could not be identified.',
        } satisfies ExtensionMessage);
      }
      return extractionController.download(
        message.requestId, tabId, message.output, message.sourceRef,
      );
    }
    default:
      return undefined;
  }
});
