import {
  createYtDlp,
  type YtDlp,
  type YtDlpOptions,
  type YtDlpProgress,
} from '@project516/yt-dlp-wasm';
import {
  ExtractionFailure,
  type ExtractedFile,
  type ExtractedFormat,
  type ExtractionEngine,
  type ExtractionProgress,
  type ExtractionRequest,
  type ExtractionResult,
  type SiteSupport,
} from '@unfoxy/extractor';

interface YtDlpFormat {
  format_id?: string;
  url?: string;
  ext?: string;
  protocol?: string;
  format_note?: string;
  resolution?: string;
  width?: number;
  height?: number;
  fps?: number;
  dynamic_range?: string;
  tbr?: number;
  abr?: number;
  filesize?: number;
  filesize_approx?: number;
  vcodec?: string;
  acodec?: string;
  direct?: boolean;
}

interface YtDlpInfo extends YtDlpFormat {
  id?: string;
  title?: string;
  thumbnail?: string;
  duration?: number;
  formats?: YtDlpFormat[];
}

interface SavedInfo {
  info: Record<string, unknown>;
  formats: Map<string, YtDlpFormat>;
}

interface CachedPageInfo {
  pageUrl: string;
  userAgent?: string;
  info: YtDlpInfo;
  expiresAt: number;
}

const PAGE_INFO_CACHE_TTL_MS = 2 * 60 * 1000;

export interface YtDlpRuntimeAssets {
  pyodideIndexURL: string;
  ffmpegCoreURL: string;
  wheelManifestURL: string;
}

/**
 * yt-dlp running in Pyodide inside the bundled browser worker. Every required
 * runtime asset is supplied by the extension package; no proxy or CDN is
 * configured by default.
 */
export class YtDlpWasmEngine implements ExtractionEngine {
  readonly id = 'yt-dlp-wasm';
  readonly availability = 'experimental' as const;
  private runtime: YtDlp | null = null;
  private initialization: Promise<YtDlp> | null = null;
  private terminated = false;
  private runtimeGeneration = 0;
  private readonly inspected = new Map<string, SavedInfo>();
  private readonly runtimeLogs: string[] = [];
  private cachedPageInfo: CachedPageInfo | null = null;
  private runtimeCookieJar = '';
  private initializationCookieJar: string | null = null;

  constructor(
    private readonly assets: YtDlpRuntimeAssets,
    private readonly runtimeFactory: (options: YtDlpOptions) => Promise<YtDlp> = createYtDlp,
  ) {}

  async supports(pageUrl: string): Promise<SiteSupport | undefined> {
    if (!isJspiAvailable()) return undefined;
    try {
      const url = new URL(pageUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    } catch {
      return undefined;
    }

    return {
      providerId: this.id,
      label: 'yt-dlp (experimental)',
      outputs: ['mp4', 'mp3', 'source'],
      requiresAuthentication: false,
      availability: 'experimental',
    };
  }

  async extract(
    request: ExtractionRequest,
    onProgress?: (progress: ExtractionProgress) => void,
  ): Promise<ExtractionResult> {
    // Retain only the latest page inspection; format metadata may hold large
    // extractor objects and only one popup selection is active at a time.
    this.inspected.clear();
    this.runtimeLogs.length = 0;
    onProgress?.({ stage: 'checking', percent: 0, message: 'Loading bundled extractor…' });
    let runtime: YtDlp;
    try {
      runtime = await this.getRuntime(request.browserCookieJar);
    } catch (error) {
      throw new ExtractionFailure(
        'engine-unavailable',
        `The bundled extractor could not start: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
    onProgress?.({ stage: 'extracting', percent: 5, message: 'Reading page formats…' });
    this.runtimeLogs.length = 0;
    let info = this.cachedInfoFor(request);
    if (!info) {
      try {
        info = (await runtime.extractInfo(request.pageUrl, {
          noplaylist: true,
          no_warnings: false,
          ...(request.browserUserAgent ? { http_headers: { 'User-Agent': request.browserUserAgent } } : {}),
        })) as YtDlpInfo;
        if (!request.browserCookieJar) {
          this.cachedPageInfo = {
            pageUrl: request.pageUrl,
            ...(request.browserUserAgent ? { userAgent: request.browserUserAgent } : {}),
            info,
            expiresAt: Date.now() + PAGE_INFO_CACHE_TTL_MS,
          };
        }
      } catch (error) {
        const failure = classifyFailure(error, this.runtimeLogs.join('\n'));
        this.runtimeLogs.length = 0;
        throw failure;
      }
    }

    const formatEntries = normalizeFormats(info);
    const formats = new Map<string, YtDlpFormat>();
    const resultFormats: ExtractedFormat[] = [];

    for (const format of formatsForOutput(formatEntries, request.output)) {
      const hasVideo = hasVideoTrack(format);
      const hasAudio = hasAudioTrack(format);
      if (!hasVideo && !hasAudio) continue;

      const id = format.format_id || 'best';
      const ref = JSON.stringify({
        id,
        hasVideo,
        hasAudio,
        direct: format.direct,
        ext: format.ext?.toLowerCase(),
        sourceBitrateKbps: audioSourceBitrate(format, hasVideo),
      });
      formats.set(ref, format);
      resultFormats.push({
        id,
        sourceRef: ref,
        label: formatLabel(format, hasVideo, hasAudio, request.output),
        container: containerOf(format.ext),
        hasVideo,
        hasAudio,
        width: format.width,
        height: format.height,
        bitrate: format.tbr,
      });
    }

    if (resultFormats.length === 0) {
      const outputLabel = request.output === 'mp3' ? 'audio' : 'video';
      throw new ExtractionFailure(
        'format-unavailable',
        `The page did not expose a downloadable ${outputLabel} format.`,
        false,
      );
    }

    const key = crypto.randomUUID();
    this.inspected.set(key, { info: info as Record<string, unknown>, formats });
    for (const format of resultFormats) {
      format.sourceRef = `${key}:${format.sourceRef}`;
    }

    onProgress?.({ stage: 'ready', percent: 100, message: 'Formats ready' });
    this.runtimeLogs.length = 0;
    return {
      providerId: this.id,
      title: info.title || request.pageTitle || 'Unfoxy video',
      thumbnailUrl: info.thumbnail,
      previewUrl: findPreviewUrl(info),
      durationSeconds: info.duration,
      formats: resultFormats,
    };
  }

  async download(
    request: ExtractionRequest,
    formatRef: string,
    onProgress?: (progress: ExtractionProgress) => void,
  ): Promise<ExtractedFile> {
    const separator = formatRef.indexOf(':');
    const key = formatRef.slice(0, separator);
    const formatKey = formatRef.slice(separator + 1);
    const saved = this.inspected.get(key);
    if (!saved) throw new Error('The selected format expired. Inspect the page again.');
    if (!saved.formats.has(formatKey)) throw new Error('The selected format is no longer available.');

    const selection = parseFormatRef(formatKey);
    const options = buildDownloadOptions(request.output, selection, request.browserUserAgent);

    let runtime: YtDlp;
    try {
      runtime = await this.getRuntime(request.browserCookieJar);
    } catch (error) {
      throw classifyFailure(error);
    }
    let files: Awaited<ReturnType<YtDlp['download']>>;
    this.runtimeLogs.length = 0;
    try {
      files = await runtime.download(saved.info, options, {
        onProgress: (event) => onProgress?.(mapProgress(event)),
      });
    } catch (error) {
      const failure = classifyFailure(error, this.runtimeLogs.join('\n'));
      this.runtimeLogs.length = 0;
      throw failure;
    }
    const [file] = files;
    if (!file || !('data' in file)) throw new Error('yt-dlp did not return a downloaded file.');

    this.inspected.delete(key);
    this.runtimeLogs.length = 0;
    return { name: file.name, mimeType: file.mimeType, bytes: file.data };
  }

  cancel(): void {
    this.runtimeGeneration += 1;
    this.runtime?.terminate();
    this.runtime = null;
    this.initialization = null;
    this.runtimeCookieJar = '';
    this.initializationCookieJar = null;
    this.inspected.clear();
    this.cachedPageInfo = null;
    this.runtimeLogs.length = 0;
  }

  terminate(): void {
    this.terminated = true;
    this.cancel();
  }

  releaseRuntime(): void {
    this.cancel();
  }

  clearSession(): void {
    this.inspected.clear();
    this.runtimeLogs.length = 0;
    if (!this.runtimeCookieJar && !this.initializationCookieJar) return;
    this.cancel();
  }

  private cachedInfoFor(request: ExtractionRequest): YtDlpInfo | null {
    if (request.browserCookieJar) return null;
    const cached = this.cachedPageInfo;
    if (!cached) return null;
    if (cached.expiresAt <= Date.now()) {
      this.cachedPageInfo = null;
      return null;
    }
    if (cached.pageUrl !== request.pageUrl || cached.userAgent !== request.browserUserAgent) return null;
    return cached.info;
  }

  private getRuntime(cookieJar?: string): Promise<YtDlp> {
    if (this.terminated) return Promise.reject(new Error('Extraction was cancelled.'));
    const requestedCookieJar = cookieJar ?? '';
    if (this.runtime && this.runtimeCookieJar === requestedCookieJar) {
      return Promise.resolve(this.runtime);
    }
    if (this.initialization && this.initializationCookieJar === requestedCookieJar) {
      return this.initialization;
    }
    this.runtime?.terminate();
    this.runtime = null;
    this.initialization = null;
    this.runtimeCookieJar = requestedCookieJar;
    this.initializationCookieJar = requestedCookieJar;
    const generation = this.runtimeGeneration;
    let initialization: Promise<YtDlp>;
    initialization = resolveWheelURL(this.assets.wheelManifestURL)
      .then((wheelURL) => this.runtimeFactory({
        pyodideIndexURL: this.assets.pyodideIndexURL,
        ffmpegCoreURL: this.assets.ffmpegCoreURL,
        wheelURL,
        cookies: requestedCookieJar || undefined,
        onLog: (line) => {
          this.runtimeLogs.push(line.slice(0, 800));
          if (this.runtimeLogs.length > 200) this.runtimeLogs.shift();
        },
      }))
      .then((runtime) => {
        if (this.terminated || generation !== this.runtimeGeneration || this.initializationCookieJar !== requestedCookieJar) {
          runtime.terminate();
          throw new Error('Extraction was cancelled.');
        }
        this.runtime = runtime;
        this.runtimeCookieJar = requestedCookieJar;
        return runtime;
      })
      .catch((error: unknown) => {
        if (this.initialization === initialization) {
          this.initialization = null;
          this.initializationCookieJar = null;
          this.runtimeCookieJar = '';
        }
        throw error;
      });
    this.initialization = initialization;
    return initialization;
  }
}

export function classifyFailure(error: unknown, diagnostic = ''): ExtractionFailure {
  if (error instanceof ExtractionFailure) return error;
  const message = [error instanceof Error ? error.message : String(error), diagnostic].filter(Boolean).join('\n');
  const normalized = message.toLowerCase();
  if (/drm|widevine|encrypted media|not permitted to download/.test(normalized)) {
    return new ExtractionFailure('drm-protected', 'This media is DRM-protected and cannot be downloaded.', false);
  }
  if (/no supported javascript runtime could be found|host cannot run javascript/.test(normalized)) {
    return new ExtractionFailure(
      'engine-unavailable',
      'The bundled browser runtime could not start the JavaScript challenge handler.',
      true,
    );
  }
  if (/(?:failed|unable|could not) to solve (?:the )?(?:javascript|js) challenge|(?:javascript|js) challenge (?:solver|provider).*(?:failed|unavailable)/.test(normalized)) {
    return new ExtractionFailure(
      'challenge-required',
      'The platform’s JavaScript challenge could not be completed in this browser session.',
      true,
    );
  }
  if (/explicit content|age.?restricted|adult content/.test(normalized)) {
    return new ExtractionFailure(
      'authentication-required',
      'This video requires an authorized age-verified site session.',
      false,
    );
  }
  if (/sign[ -]?in|log(?:ged)?[ -]?in|authentication required|only works when logged[ -]?in|requires? (?:an? )?account|private video|members-only/.test(normalized)) {
    return new ExtractionFailure('authentication-required', 'This page requires an account session the extractor cannot access.', false);
  }
  if (/video (?:is )?unavailable|video has been removed|removed by (?:the )?uploader|not available in (?:your )?(?:country|region)|geo.?restricted/.test(normalized)) {
    return new ExtractionFailure('format-unavailable', 'This video is unavailable or not exposed for download.', false);
  }
  if (/po token|proof.of.origin|botguard|captcha|verify you are human|challenge required/.test(normalized)) {
    return new ExtractionFailure('challenge-required', 'The platform requires a verification challenge that is not available in this browser runtime.', false);
  }
  if (/ip address (?:is )?blocked|blocked from accessing (?:this )?(?:post|video|content)/.test(normalized)) {
    return new ExtractionFailure(
      'network-error',
      'The platform blocked this request from the current network. It may be temporary or require site-authorized access.',
      true,
    );
  }
  if (/http error 401|unauthorized|http error 403|forbidden|http error 429/.test(normalized)) {
    const status = normalized.match(/http error\s+(401|403|429)/)?.[1];
    const solver = diagnostic.match(/solving js challenges using ([a-z0-9_-]+)/i)?.[1];
    const requestHosts = [...new Set(Array.from(
      `${message}\n${diagnostic}`.matchAll(/https?:\/\/([a-z0-9.-]+)/gi),
      (match) => match[1],
    ).filter((host): host is string => Boolean(host)))].slice(0, 3);
    const hostEvidence = requestHosts.length ? ` Request host: ${requestHosts.join(', ')}.` : '';
    const solverEvidence = solver ? ` The ${solver} JavaScript challenge solver ran.` : '';
    const tokenHint = solver ? ' It may also require a signed-in session or platform token.' : '';
    const failureMessage = status || solver || hostEvidence
      ? `The platform rejected the request${status ? ` (HTTP ${status})` : ''}.${hostEvidence}${solverEvidence}${tokenHint}`
      : 'The platform rejected the request. It may require an authorized browser session or may be temporarily rate-limiting requests.';
    return new ExtractionFailure(
      'network-error',
      failureMessage,
      true,
    );
  }
  if (/requested format is not available|no formats? available/.test(normalized)) {
    return new ExtractionFailure('format-unavailable', 'The platform did not expose a downloadable format for this page.', false);
  }
  if (/unsupported url|no suitable extractor/.test(normalized)) {
    return new ExtractionFailure('unsupported-site', 'No bundled extractor supports this page.', false);
  }
  if (/http error|network|timed out|connection|fetch failed|403 forbidden|429/.test(normalized)) {
    return new ExtractionFailure('network-error', 'The platform rejected or failed the media request. Try again later or check whether the page requires a session.', true);
  }
  return new ExtractionFailure('unknown', message || 'The extractor failed.', true);
}

async function resolveWheelURL(manifestURL: string): Promise<string> {
  const response = await fetch(manifestURL);
  if (!response.ok) throw new Error(`Could not load bundled yt-dlp wheel manifest (${response.status}).`);
  const manifest = (await response.json()) as { wheel?: unknown };
  if (typeof manifest.wheel !== 'string' || !manifest.wheel.endsWith('.whl')) {
    throw new Error('The bundled yt-dlp wheel manifest is invalid.');
  }
  return new URL(manifest.wheel, manifestURL).href;
}

export function isJspiAvailable(): boolean {
  const wasm = WebAssembly as unknown as { Suspending?: unknown; promising?: unknown };
  return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function';
}

interface FormatSelection {
  id: string;
  hasVideo: boolean;
  hasAudio: boolean;
  direct?: boolean;
  ext?: string;
  sourceBitrateKbps?: number;
}

function parseFormatRef(ref: string): FormatSelection {
  return JSON.parse(ref) as FormatSelection;
}

export function buildDownloadOptions(
  output: ExtractionRequest['output'],
  selection: FormatSelection,
  browserUserAgent?: string,
): Record<string, unknown> {
  const formatId = selection.id;
  const options: Record<string, unknown> = {
    format: formatId === 'best' ? defaultFormatSelector(output) : formatId,
    noplaylist: true,
    no_warnings: false,
    quiet: true,
    ...(browserUserAgent ? { http_headers: { 'User-Agent': browserUserAgent } } : {}),
  };

  if (output === 'mp4') {
    if (selection.direct) {
      options.format = formatId;
    } else if (selection.hasVideo && !selection.hasAudio) {
      options.format = `${formatId}+bestaudio[ext=m4a]/${formatId}+bestaudio/best[ext=mp4]`;
    }
    options.merge_output_format = 'mp4';
    if (selection.ext !== 'mp4') options.recodevideo = 'mp4';
  } else if (output === 'mp3') {
    options.format = selection.hasAudio ? formatId : 'bestaudio/best';
    options.postprocessors = [
      {
        key: 'FFmpegExtractAudio',
        preferredcodec: 'mp3',
        preferredquality: String(mp3TargetBitrate(selection.sourceBitrateKbps)),
      },
    ];
  }

  return options;
}

export function normalizeFormats(info: YtDlpInfo): YtDlpFormat[] {
  if (info.formats?.length) return info.formats;
  const ext = inferExtension(info.ext, info.url);
  if (!info.url || !ext || (!isVideoExtension(ext) && !isAudioExtension(ext))) return [info];
  return [{ ...info, ext, format_id: info.format_id || 'best', direct: true }];
}

export function findPreviewUrl(info: YtDlpInfo): string | undefined {
  const candidates = info.formats?.filter((format) =>
    typeof format.url === 'string' && hasVideoTrack(format) && isProgressivePreview(format),
  ) ?? [];
  // Prefer a small rendition so hover previews use less bandwidth.
  candidates.sort((left, right) => {
    const leftHeight = left.height ?? Number.MAX_SAFE_INTEGER;
    const rightHeight = right.height ?? Number.MAX_SAFE_INTEGER;
    return leftHeight - rightHeight;
  });
  const preview = candidates[0]?.url ?? (hasVideoTrack(info) && isProgressivePreview(info) ? info.url : undefined);
  if (!preview) return undefined;
  try {
    const url = new URL(preview);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function isProgressivePreview(format: YtDlpFormat): boolean {
  const ext = inferExtension(format.ext, format.url);
  if (ext !== 'mp4' && ext !== 'webm') return false;
  if (format.protocol && format.protocol !== 'http' && format.protocol !== 'https') return false;
  return true;
}

/** Keep the quality menu aligned with the selected output type. */
export function formatsForOutput(
  formats: YtDlpFormat[],
  output: ExtractionRequest['output'],
): YtDlpFormat[] {
  if (output === 'mp3') {
    const audioFormats = formats.filter((format) => hasAudioTrack(format));
    const audioOnlyFormats = audioFormats.filter((format) => !hasVideoTrack(format));
    return deduplicateAudioQualities(audioOnlyFormats.length ? audioOnlyFormats : audioFormats);
  }
  if (output === 'mp4') {
    return deduplicateVideoQualities(formats.filter((format) => hasVideoTrack(format)));
  }
  return formats;
}

/** Keep one source per resulting MP3 bitrate, choosing the highest input rate. */
function deduplicateAudioQualities(formats: YtDlpFormat[]): YtDlpFormat[] {
  const selected = new Map<number, YtDlpFormat>();
  for (const format of formats) {
    const targetBitrate = mp3TargetBitrate(audioSourceBitrate(format, hasVideoTrack(format)));
    const current = selected.get(targetBitrate);
    if (!current || compareAudioFormats(format, current) > 0) selected.set(targetBitrate, format);
  }
  return [...selected.entries()]
    .sort(([left], [right]) => right - left)
    .map(([, format]) => format);
}

function audioSourceBitrate(format: YtDlpFormat, hasVideo: boolean): number | undefined {
  return format.abr ?? (!hasVideo ? format.tbr : undefined);
}

function compareAudioFormats(left: YtDlpFormat, right: YtDlpFormat): number {
  const score = (format: YtDlpFormat): number[] => [
    Number.isFinite(audioSourceBitrate(format, hasVideoTrack(format)))
      ? audioSourceBitrate(format, hasVideoTrack(format))!
      : -1,
    inferExtension(format.ext, format.url) === 'm4a' ? 1 : 0,
    format.protocol === undefined || format.protocol === 'http' || format.protocol === 'https' ? 1 : 0,
    Number.isFinite(format.filesize ?? format.filesize_approx)
      ? (format.filesize ?? format.filesize_approx)!
      : -1,
  ];
  const leftScore = score(left);
  const rightScore = score(right);
  for (let index = 0; index < leftScore.length; index += 1) {
    if (leftScore[index] !== rightScore[index]) return leftScore[index]! - rightScore[index]!;
  }
  return 0;
}

/**
 * Provider extractors can expose the same resolution through several clients
 * and protocols. Keep one best source per visible quality while retaining
 * meaningful frame-rate and HDR variants.
 */
function deduplicateVideoQualities(formats: YtDlpFormat[]): YtDlpFormat[] {
  const selected = new Map<string, YtDlpFormat>();
  formats.forEach((format) => {
    const quality = videoQualityKey(format);
    const current = selected.get(quality);
    if (!current || compareVideoFormats(format, current) > 0) selected.set(quality, format);
  });
  return [...selected.values()]
    .sort((left, right) => compareVideoQualities(right, left));
}

function compareVideoQualities(left: YtDlpFormat, right: YtDlpFormat): number {
  const heightDifference = (left.height ?? 0) - (right.height ?? 0);
  if (heightDifference !== 0) return heightDifference;
  const frameRateDifference = (left.fps ?? 0) - (right.fps ?? 0);
  if (frameRateDifference !== 0) return frameRateDifference;
  return Number(isHdr(left.dynamic_range)) - Number(isHdr(right.dynamic_range));
}

function isHdr(dynamicRange?: string): boolean {
  return Boolean(dynamicRange && dynamicRange.toLowerCase() !== 'sdr');
}

function videoQualityKey(format: YtDlpFormat): string {
  const resolution = format.height && Number.isFinite(format.height)
    ? `height:${Math.round(format.height)}`
    : format.resolution && format.resolution.toLowerCase() !== 'audio only'
      ? `resolution:${format.resolution.toLowerCase()}`
      : format.format_note?.trim()
        ? `note:${format.format_note.trim().toLowerCase()}`
        : `unknown:${hasAudioTrack(format) ? 'muxed' : 'video'}`;
  const frameRate = format.fps && Number.isFinite(format.fps) ? Math.round(format.fps) : 0;
  const dynamicRange = format.dynamic_range?.toLowerCase() ?? '';
  return `${resolution}|fps:${frameRate}|range:${dynamicRange}`;
}

function compareVideoFormats(left: YtDlpFormat, right: YtDlpFormat): number {
  const score = (format: YtDlpFormat): number[] => [
    inferExtension(format.ext, format.url) === 'mp4' ? 1 : 0,
    format.protocol === undefined || format.protocol === 'http' || format.protocol === 'https' ? 1 : 0,
    hasAudioTrack(format) ? 1 : 0,
    Number.isFinite(format.tbr) ? format.tbr! : -1,
    Number.isFinite(format.filesize ?? format.filesize_approx)
      ? (format.filesize ?? format.filesize_approx)!
      : -1,
  ];
  const leftScore = score(left);
  const rightScore = score(right);
  for (let index = 0; index < leftScore.length; index += 1) {
    if (leftScore[index] !== rightScore[index]) return leftScore[index]! - rightScore[index]!;
  }
  return 0;
}

function hasVideoTrack(format: YtDlpFormat): boolean {
  if (format.vcodec !== undefined) return format.vcodec !== 'none';
  return isVideoExtension(inferExtension(format.ext, format.url) ?? '');
}

function hasAudioTrack(format: YtDlpFormat): boolean {
  if (format.acodec !== undefined) return format.acodec !== 'none';
  const ext = inferExtension(format.ext, format.url) ?? '';
  return isAudioExtension(ext) || isVideoExtension(ext);
}

function inferExtension(ext?: string, url?: string): string | undefined {
  if (ext) return ext.toLowerCase();
  if (!url) return undefined;
  try {
    return new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
  } catch {
    return undefined;
  }
}

function isAudioExtension(ext: string): boolean {
  return ['aac', 'flac', 'm4a', 'mka', 'mp3', 'oga', 'ogg', 'opus', 'wav', 'wma'].includes(ext);
}

function isVideoExtension(ext: string): boolean {
  return ['3gp', 'avi', 'flv', 'm2ts', 'm4v', 'mkv', 'mov', 'mp4', 'mpeg', 'mpg', 'mts', 'ts', 'webm'].includes(ext);
}

function defaultFormatSelector(output: ExtractionRequest['output']): string {
  switch (output) {
    case 'mp3':
      return 'bestaudio/best';
    case 'mp4':
      return 'bestvideo*+bestaudio/best[ext=mp4]/best';
    case 'source':
      return 'bestvideo*+bestaudio/best';
  }
}

export function formatLabel(
  format: YtDlpFormat,
  hasVideo: boolean,
  hasAudio: boolean,
  output: ExtractionRequest['output'] = 'source',
): string {
  const parts: string[] = [];
  if (output === 'mp3') {
    parts.push('Audio');
    const bitrate = audioSourceBitrate(format, hasVideo);
    if (bitrate && Number.isFinite(bitrate)) parts.push(`${Math.round(bitrate)} kbps`);
    if (hasVideo) parts.push(`from ${format.height ? `${format.height}p ` : ''}video`);
    if (format.ext) parts.push(`${format.ext.toUpperCase()} input`);
    parts.push(`MP3 ${mp3TargetBitrate(bitrate)} kbps`);
    if (parts.length === 1 && format.format_note) parts.push(format.format_note);
    return parts.join(' · ') || format.format_id || 'Audio';
  }
  if (format.height) parts.push(`${format.height}p`);
  else if (format.resolution && format.resolution !== 'audio only') parts.push(format.resolution);
  if (format.fps && Number.isFinite(format.fps)) parts.push(`${Math.round(format.fps)} fps`);
  if (format.dynamic_range && format.dynamic_range.toLowerCase() !== 'sdr') parts.push(format.dynamic_range.toUpperCase());
  if (hasVideo && hasAudio) parts.push('Video + audio');
  else if (hasVideo) parts.push('Video');
  else if (hasAudio) parts.push('Audio');
  const formatNote = format.format_note?.trim();
  const resolutionLabel = format.height ? `${format.height}p` : format.resolution?.trim();
  if (formatNote && formatNote.toLowerCase() !== resolutionLabel?.toLowerCase()) parts.push(formatNote);
  if (format.ext) parts.push(format.ext.toUpperCase());
  const size = format.filesize ?? format.filesize_approx;
  if (size !== undefined && Number.isFinite(size) && size > 0) {
    // These are source-format sizes; MP3 conversion and MP4 merging can change the result.
    parts.push(`~${formatSize(size)}`);
  }
  return parts.join(' · ') || format.format_id || 'Best available';
}

function mp3TargetBitrate(sourceBitrateKbps?: number): number {
  const standardRates = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  if (sourceBitrateKbps === undefined || !Number.isFinite(sourceBitrateKbps) || sourceBitrateKbps <= 0) {
    return 192;
  }
  return standardRates.find((bitrate) => bitrate >= sourceBitrateKbps) ?? 320;
}

function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

function containerOf(ext?: string): ExtractedFormat['container'] {
  switch (ext?.toLowerCase()) {
    case 'mp4':
    case 'webm':
    case 'mkv':
    case 'mp3':
    case 'm4a':
      return ext.toLowerCase() as ExtractedFormat['container'];
    default:
      return 'unknown';
  }
}

function mapProgress(event: YtDlpProgress): ExtractionProgress {
  if (event.type === 'postprocessor') {
    return {
      stage: 'converting',
      percent: event.status === 'finished' ? 100 : undefined,
      message: `${event.status === 'finished' ? 'Finished' : 'Converting'}: ${event.postprocessor}`,
    };
  }
  const stage = event.status === 'finished' ? 'saving' : 'downloading';
  const percent =
    event.downloadedBytes !== null && event.totalBytes
      ? Math.min(99, Math.round((event.downloadedBytes / event.totalBytes) * 100))
      : undefined;
  return {
    stage,
    percent,
    message: event.status === 'finished' ? 'Preparing output…' : 'Downloading…',
  };
}
