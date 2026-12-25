import { DEFAULT_UNFOXY_PREFERENCES, type DetectedStream, type DownloadProgress, type ExtensionMessage, type UnfoxyPreferences } from '@unfoxy/shared';
import { syncPopupThemeVariables } from './theme.js';
import { loadPreferences, maxHeightForQualityCap } from './preferences.js';
import {
  qualityOptionsForOutput,
  usesDetectedStreamDownloader,
  videoOutputLabel,
} from './quality-options.js';
import {
  mediaCardFromExtraction,
  mediaCardFromExtractionActivity,
  mediaCardFromStream,
} from './media-card-model.js';
import { PopupSession } from './popup-session.js';
import { resolveEmptyTabView } from './popup-view-state.js';
import { mountLoadingFeedback } from './loading-feedback.js';
import { operationPresentation, transitionOperation, type OperationEvent, type OperationState } from './media-operation.js';
import {
  addThumbnailProgress,
  clearThumbnailProgress as clearCardThumbnailProgress,
  createMediaCard,
  updateThumbnailProgress,
} from './media-card-ui.js';

const streamsContainer = document.getElementById('streams-container');
const refreshBtn = document.getElementById('refresh-btn') as HTMLButtonElement | null;
const settingsBtn = document.getElementById('settings-btn') as HTMLButtonElement | null;
let currentPreferences: UnfoxyPreferences = { ...DEFAULT_UNFOXY_PREFERENCES };
let defaultUseBrowserCookies = false;

const progressNodes = new Map<
  string,
  {
    applyProgress: (progress: DownloadProgress) => void;
  }
>();
const extractionProgressNodes = new Map<string, {
  thumbnail: HTMLElement;
  ring: HTMLElement;
  percent: HTMLElement;
  applyStage?: (stage: string) => void;
}>();
let latestActiveDownloads = new Map<string, DownloadProgress>();
let activePreview: HTMLVideoElement | null = null;

function ensureThumbnailProgress(
  key: string,
  thumbnail: HTMLElement,
  applyStage?: (stage: string) => void,
) {
  const existing = extractionProgressNodes.get(key);
  if (existing && existing.thumbnail === thumbnail && thumbnail.querySelector('.thumb-download-progress')) {
    if (applyStage) {
      existing.applyStage = applyStage;
    }
    return existing;
  }
  const progress = addThumbnailProgress(thumbnail);
  const entry = { thumbnail, ...progress, applyStage };
  extractionProgressNodes.set(key, entry);
  return entry;
}

function clearThumbnailProgress(key: string): void {
  const nodes = extractionProgressNodes.get(key);
  if (!nodes) return;
  clearCardThumbnailProgress(nodes);
  extractionProgressNodes.delete(key);
}

async function getActiveTab(): Promise<browser.tabs.Tab | null> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

async function getActiveTabId(): Promise<number | null> {
  const tab = await getActiveTab();
  return tab?.id ?? null;
}

function createSvgIcon(viewBox: string, pathData: string, className: string): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');

  svg.appendChild(path);
  return svg;
}

function enableThumbnailPreview(
  thumbnail: HTMLElement,
  titleText: string,
  previewUrl?: string,
  requestId?: string,
  tabId?: number,
  stream?: DetectedStream,
): void {
  const supportsLazyStreamPreview = stream !== undefined && (stream.protocol === 'hls' || stream.protocol === 'dash');
  if ((!previewUrl || !isAllowedPreviewUrl(previewUrl)) && !supportsLazyStreamPreview) return;
  if (thumbnail.dataset.previewBound === 'true') return;
  thumbnail.dataset.previewBound = 'true';
  thumbnail.tabIndex = 0;
  thumbnail.setAttribute('role', 'img');
  thumbnail.setAttribute('aria-label', `Video preview: ${titleText}`);
  let resolvedPreviewUrl = previewUrl && isAllowedPreviewUrl(previewUrl) ? previewUrl : undefined;
  let streamPreviewFailed = false;
  const startPreview = async () => {
    if (thumbnail.querySelector('video')) return;
    if (!resolvedPreviewUrl && streamPreviewFailed) return;
    stopThumbnailPreview(activePreview);
    const video = document.createElement('video');
    video.className = 'thumb-preview';
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'none';
    video.addEventListener('playing', () => thumbnail.classList.add('is-previewing'), { once: true });
    video.addEventListener('error', () => {
      thumbnail.classList.remove('is-previewing');
      if (video.parentElement === thumbnail) stopThumbnailPreview(video);
    }, { once: true });
    thumbnail.prepend(video);
    activePreview = video;
    if (requestId && tabId !== undefined) {
      try {
        const result = await browser.runtime.sendMessage({ type: 'PREVIEW_START', requestId, tabId }) as { ok?: boolean };
        if (!result.ok || !thumbnail.matches(':hover, :focus')) {
          stopPreview();
          return;
        }
      } catch {
        stopPreview();
        return;
      }
    } else if (!resolvedPreviewUrl && stream) {
      try {
        const result = await browser.runtime.sendMessage({
          type: 'GET_STREAM_PREVIEW',
          streamId: stream.id,
        } satisfies ExtensionMessage) as { ok?: boolean; previewUrl?: string };
        if (!result.ok || !result.previewUrl || !isAllowedPreviewUrl(result.previewUrl)) {
          streamPreviewFailed = true;
          stopPreview();
          return;
        }
        resolvedPreviewUrl = result.previewUrl;
        if (!thumbnail.matches(':hover, :focus')) {
          stopPreview();
          return;
        }
      } catch {
        streamPreviewFailed = true;
        stopPreview();
        return;
      }
    }
    if (!resolvedPreviewUrl) {
      stopPreview();
      return;
    }
    video.src = resolvedPreviewUrl;
    void video.play().catch(() => {});
  };
  const stopPreview = () => {
    thumbnail.classList.remove('is-previewing');
    stopThumbnailPreview(thumbnail.querySelector('video'));
    if (requestId && tabId !== undefined) {
      void browser.runtime.sendMessage({ type: 'PREVIEW_STOP', requestId, tabId }).catch(() => {});
    }
  };
  const endPreview = () => {
    stopPreview();
  };
  thumbnail.addEventListener('mouseenter', startPreview);
  thumbnail.addEventListener('mouseleave', endPreview);
  thumbnail.addEventListener('focus', startPreview);
  thumbnail.addEventListener('blur', endPreview);
}

function isAllowedPreviewUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return true;
    }
    if (parsed.protocol === 'blob:' && typeof location === 'object' && location.origin) {
      return value.startsWith(`blob:${location.origin}/`);
    }
    return false;
  } catch {
    return false;
  }
}

function stopThumbnailPreview(video: HTMLVideoElement | null): void {
  if (!video) return;
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.remove();
  if (activePreview === video) activePreview = null;
}

const ICON_DOWNLOAD_PATH = 'M8 2.25v7.5m0 0-3-3m3 3 3-3M2.75 13.25h10.5';
const ICON_RETRY_PATH = 'M13.5 8a5.5 5.5 0 1 1-1.45-3.73M13.5 2.5v2.75h-2.75';
const ICON_CHECK_PATH = 'M3.25 8.5 6.5 11.75 12.75 4.75';
const ICON_GLOBE_PATH =
  'M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5ZM1.95 8h12.1M8 1.75c1.75 1.85 2.65 4 2.65 6.25S9.75 12.4 8 14.25M8 1.75C6.25 3.6 5.35 5.75 5.35 8s.9 4.4 2.65 6.25';
const ICON_SHIELD_PATH =
  'M8 1.75 2.75 3.85v4.1c0 3.1 2.2 5.45 5.25 6.3 3.05-.85 5.25-3.2 5.25-6.3v-4.1L8 1.75Z';
const ICON_INFO_PATH =
  'M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5ZM8 7.25v3.5M8 5.15h.01';

function createDownloadIcon(): SVGSVGElement {
  return createSvgIcon('0 0 16 16', ICON_DOWNLOAD_PATH, 'action-icon');
}

function updateSvgIconPath(svg: SVGSVGElement, pathData: string): void {
  const path = svg.querySelector('path');
  if (path) {
    path.setAttribute('d', pathData);
  }
}

function renderEmptyPanelState(
  container: HTMLElement,
  options: {
    iconPath: string;
    title: string;
    description: string;
    actions?: HTMLElement[];
  },
): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'empty-panel-state';

  const iconBox = document.createElement('div');
  iconBox.className = 'empty-panel-icon';
  iconBox.setAttribute('aria-hidden', 'true');
  iconBox.appendChild(createSvgIcon('0 0 16 16', options.iconPath, ''));

  const heading = document.createElement('p');
  heading.className = 'empty-panel-title';
  heading.textContent = options.title;

  const desc = document.createElement('p');
  desc.className = 'empty-panel-desc';
  desc.textContent = options.description;

  wrapper.append(iconBox, heading, desc);

  if (options.actions && options.actions.length > 0) {
    const actionsRow = document.createElement('div');
    actionsRow.className = 'empty-panel-actions';
    actionsRow.append(...options.actions);
    wrapper.appendChild(actionsRow);
  }

  container.replaceChildren(wrapper);
  return wrapper;
}

async function renderEmptyState(): Promise<void> {
  if (!streamsContainer) {
    return;
  }

  const activeTab = await getActiveTab();
  const tabId = activeTab?.id ?? null;
  if (tabId !== null) {
    try {
      const activity = await browser.runtime.sendMessage({
        type: 'GET_EXTRACTION_ACTIVITY', tabId,
      } satisfies ExtensionMessage) as ExtensionMessage;
      if (
        activity.type === 'EXTRACTION_ACTIVITY' &&
        ((activity.downloading && activity.requestId) || activity.completed)
      ) {
        const preview = createMediaCard(
          mediaCardFromExtractionActivity(activity),
          (thumbnail, title, previewUrl) =>
            enableThumbnailPreview(thumbnail, title, previewUrl, activity.requestId, tabId),
        );
        preview.classList.add('extracted-media-card');
        streamsContainer.appendChild(preview);
        appendDownloadControls(preview, undefined, { extractionActivity: activity });
        return;
      }
    } catch {
      // A fresh inspection can still start if activity lookup is unavailable.
    }
  }

  let hasWebsiteAccess = true;
  try {
    hasWebsiteAccess = await browser.permissions.contains({ origins: ['<all_urls>'] });
  } catch {
    // Permissions API check failed; proceed based on active tab URL.
  }

  const view = resolveEmptyTabView({ tabUrl: activeTab?.url, hasWebsiteAccess });
  if (view.kind === 'no-public-page') {
    renderEmptyPanelState(streamsContainer, {
      iconPath: ICON_GLOBE_PATH,
      title: view.title,
      description: view.description,
    });
    return;
  }

  if (view.kind === 'permission-required') {
    const grantBtn = document.createElement('button');
    grantBtn.type = 'button';
    grantBtn.className = 'acorn-btn acorn-btn-primary';
    grantBtn.textContent = 'Allow website access';
    grantBtn.addEventListener('click', async () => {
      grantBtn.disabled = true;
      try {
        const granted = await browser.permissions.request({ origins: ['<all_urls>'] });
        if (granted) {
          void refresh();
          return;
        }
      } catch {
        // Re-enable button so the user can retry granting access.
      }
      grantBtn.disabled = false;
    });
    renderEmptyPanelState(streamsContainer, {
      iconPath: ICON_SHIELD_PATH,
      title: view.title,
      description: view.description,
      actions: [grantBtn],
    });
    return;
  }

  appendDownloadControls(streamsContainer, undefined);
}

type ExtractionActivityMessage = Extract<ExtensionMessage, { type: 'EXTRACTION_ACTIVITY' }>;

interface AppendDownloadControlsOptions {
  activeProgress?: DownloadProgress;
  extractionActivity?: ExtractionActivityMessage;
}

function appendDownloadControls(
  parent: HTMLElement,
  stream: DetectedStream | undefined,
  options?: AppendDownloadControlsOptions,
): void {
  const activity = options?.extractionActivity;
  const row = document.createElement('div');
  row.className = 'stream-controls';
  row.hidden = !stream && !activity;
  const quality = document.createElement('select');
  quality.className = 'quality-select';
  quality.setAttribute('aria-label', 'Select quality');
  const initialOutput = activity?.output ?? currentPreferences.defaultOutput;
  const initialQuality = qualityOptionsForOutput(stream, initialOutput);
  quality.replaceChildren(...initialQuality.options.map(({ label, value }) => new Option(label, value)));
  let selectedUrl = initialQuality.selectedUrl;
  const selectedAudioUrl = stream
    ? (stream.audioRenditions.find((audio) => audio.isDefault) ?? stream.audioRenditions[0])?.url
    : undefined;
  const output = document.createElement('select');
  output.className = 'output-select';
  output.setAttribute('aria-label', 'Output format');
  const videoLabel = videoOutputLabel(stream);
  output.title = `Output format: Video (${videoLabel}) or Audio (MP3)`;
  output.add(new Option(videoLabel, 'mp4'));
  output.add(new Option('MP3', 'mp3'));
  output.value = initialOutput;
  const usesStreamDownloader = () =>
    usesDetectedStreamDownloader(stream, output.value as 'mp4' | 'mp3');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'acorn-btn acorn-btn-secondary';
  const downloadIcon = createDownloadIcon();
  const operationSpinner = document.createElement('span');
  operationSpinner.className = 'operation-spinner';
  operationSpinner.setAttribute('aria-hidden', 'true');
  operationSpinner.style.display = 'none';
  const buttonText = document.createElement('span');
  button.append(downloadIcon, operationSpinner, buttonText);
  const status = document.createElement('p');
  status.className = 'extract-status';
  status.setAttribute('role', 'status');
  const setStatus = (text: string, tone: 'neutral' | 'success' | 'error' = 'neutral') => {
    status.textContent = text;
    status.classList.toggle('is-success', tone === 'success');
    status.classList.toggle('is-error', tone === 'error');
  };
  let formats: Array<{
    sourceRef: string;
    label: string;
    height?: number;
    hasVideo?: boolean;
    hasAudio?: boolean;
  }> = [];
  let operationState: OperationState = options?.activeProgress || (activity?.downloading && activity.requestId)
    ? { phase: 'running' }
    : activity?.completed
      ? { phase: 'complete' }
      : { phase: 'idle' };
  let cancelRequested = false;
  let useBrowserCookies = defaultUseBrowserCookies;
  let sessionRetryButton: HTMLButtonElement | null = null;
  let emptyFailureNode: HTMLElement | null = null;
  let requestId = activity?.requestId ?? crypto.randomUUID();
  let activeDownloadJobId = options?.activeProgress?.jobId;
  // The background controller owns extraction, so closing this short-lived
  // popup must not release its runtime or interrupt quality loading.
  status.dataset.requestId = requestId;
  if (activity?.completed && !activity.downloading) {
    setStatus('Download sent to Firefox.', 'success');
  }
  let disposeLoadingFeedback: (() => void) | undefined;
  const findThumbnail = () =>
    parent.querySelector<HTMLElement>('.thumb-wrap') ??
    parent.querySelector<HTMLElement>('.extracted-media-card .thumb-wrap');
  const updateOperation = (event?: OperationEvent) => {
    if (event) operationState = transitionOperation(operationState, event);
    const view = operationPresentation(operationState, {
      usesStreamDownloader: usesStreamDownloader(),
      canCancel: true,
    });
    buttonText.textContent = view.label;
    button.disabled = view.disabled;
    operationSpinner.style.display = view.busy ? 'inline-block' : 'none';
    downloadIcon.style.display = view.busy ? 'none' : '';
    updateSvgIconPath(
      downloadIcon,
      operationState.phase === 'failed'
        ? ICON_RETRY_PATH
        : operationState.phase === 'complete'
          ? ICON_CHECK_PATH
          : ICON_DOWNLOAD_PATH,
    );
    button.classList.toggle('is-operation-busy', view.busy);
    button.classList.toggle('is-cancel-action', view.cancelAction);
    quality.disabled = view.selectorsDisabled;
    output.disabled = view.selectorsDisabled;
  };
  quality.addEventListener('change', () => {
    selectedUrl = quality.value || stream?.url || '';
    if (operationState.phase === 'complete' || operationState.phase === 'failed') {
      setStatus('');
      if (usesStreamDownloader()) {
        updateOperation({ type: 'reset' });
      } else {
        formats = [];
        updateOperation({ type: 'reset' });
      }
    }
  });
  const applyOperationStage = (stage: string) => {
    if (stage === 'completed' || stage === 'failed' || stage === 'cancelled') {
      cancelRequested = false;
      updateOperation({ type: 'progress', phase: stage });
      if (stage === 'completed') {
        setStatus('Download sent to Firefox.', 'success');
      } else if (stage === 'cancelled') {
        setStatus('Extraction cancelled.');
      } else {
        setStatus('Download failed. You can retry.', 'error');
      }
    }
  };
  updateOperation();
  output.addEventListener('change', () => {
    const wasComplete = operationState.phase === 'complete';
    formats = [];
    updateOperation({ type: 'reset' });
    void browser.runtime.sendMessage({ type: 'RELEASE_EXTRACTION', requestId, reason: 'selection-changed' }).catch(() => {});
    requestId = crypto.randomUUID();
    status.dataset.requestId = requestId;
    sessionRetryButton?.remove();
    sessionRetryButton = null;
    emptyFailureNode?.remove();
    emptyFailureNode = null;
    const nextQuality = qualityOptionsForOutput(stream, output.value as 'mp4' | 'mp3');
    quality.replaceChildren(...nextQuality.options.map(({ label, value }) => new Option(label, value)));
    selectedUrl = nextQuality.selectedUrl;
    setStatus('');
    updateOperation();
    if (!stream && !wasComplete) {
      // Reinspect for the selected output so MP3 and MP4 expose their own formats.
      queueMicrotask(() => { if (button.isConnected) button.click(); });
    }
  });
  button.addEventListener('click', async () => {
    if (operationState.phase === 'loading-options' || operationState.phase === 'running') {
      if (cancelRequested) return;
      const cancellingOptions = operationState.phase === 'loading-options';
      cancelRequested = true;
      updateOperation({ type: 'cancel' });
      if (stream && usesStreamDownloader()) {
        setStatus('Stopping download…');
        try {
          const result = await browser.runtime.sendMessage({
            type: 'CANCEL_DOWNLOAD', jobId: activeDownloadJobId || stream.id,
          } satisfies ExtensionMessage) as { ok?: boolean };
          if (!result.ok) {
            cancelRequested = false;
            updateOperation({ type: 'cancel-rejected' });
            setStatus('This download has already finished.');
          }
        } catch {
          cancelRequested = false;
          updateOperation({ type: 'cancel-rejected' });
          setStatus('Could not cancel this download.', 'error');
        }
        return;
      }
      setStatus(cancellingOptions ? 'Stopping extraction…' : 'Stopping download…');
      try {
        const result = await browser.runtime.sendMessage({ type: 'CANCEL_EXTRACTION', requestId }) as { ok?: boolean };
        if (!result.ok) {
          cancelRequested = false;
          updateOperation({ type: 'cancel-rejected' });
          setStatus('This extraction has already finished.');
        }
      } catch {
        cancelRequested = false;
        updateOperation({ type: 'cancel-rejected' });
        setStatus('Could not cancel this extraction.', 'error');
      }
      return;
    }
    let canRetryWithSession = false;
    let retryAllowed = true;
    const requestOutput = output.value as 'mp4' | 'mp3';
    if (stream && usesStreamDownloader()) {
      cancelRequested = false;
      activeDownloadJobId = stream.id;
      updateOperation({ type: 'download' });
      setStatus('');
      const thumbnail = findThumbnail();
      if (thumbnail) {
        updateThumbnailProgress(ensureThumbnailProgress(stream.id, thumbnail), undefined);
      }
      try {
        const result = await browser.runtime.sendMessage({
          type: 'START_DOWNLOAD', streamId: stream.id, variantUrl: selectedUrl,
          audioGroupId: selectedAudioUrl, filename: stream.title,
        } satisfies ExtensionMessage) as { ok?: boolean; jobId?: string; error?: string };
        if (!result.ok) throw new Error(result.error || 'Could not start the download.');
        if (result.jobId) activeDownloadJobId = result.jobId;
      } catch (error) {
        clearThumbnailProgress(stream.id);
        activeDownloadJobId = undefined;
        updateOperation({ type: 'failed', retryable: true });
        setStatus(error instanceof Error ? error.message : String(error), 'error');
      }
      return;
    }
    const tabId = await getActiveTabId();
    if (tabId === null) {
      status.textContent = 'The active page is no longer available.';
      return;
    }
    cancelRequested = false;
    try {
      if (formats.length === 0) {
        emptyFailureNode?.remove();
        emptyFailureNode = null;
        updateOperation({ type: 'inspect' });
        status.classList.add('is-loading');
        setStatus('Loading qualities');
        if (!stream) {
          disposeLoadingFeedback = mountLoadingFeedback(status, {
            messages: ['Unfoxing…', 'Ready soon…'],
            hint: 'Close me. I’ll keep unfoxing.',
            onCancel: () => {
              if (button.isConnected) button.click();
            },
          });
        }
        const result = await browser.runtime.sendMessage({
          type: 'EXTRACT_PAGE', requestId, tabId, output: requestOutput, useBrowserCookies,
        } satisfies ExtensionMessage) as ExtensionMessage;
        if (result.type !== 'EXTRACT_PAGE_RESULT' || !result.ok) {
          canRetryWithSession = result.type === 'EXTRACT_PAGE_RESULT'
            && ['network-error', 'authentication-required', 'challenge-required'].includes(result.errorCode ?? '');
          retryAllowed = result.type !== 'EXTRACT_PAGE_RESULT'
            || result.errorRetryable !== false
            || canRetryWithSession;
          throw new Error(result.type === 'EXTRACT_PAGE_RESULT' ? result.error : 'Could not inspect this page.');
        }
        formats = result.formats ?? [];
        updateOperation({ type: 'options-loaded', count: formats.length });
        if (formats.length > 0) {
          void browser.runtime.sendMessage({ type: 'EXTRACTION_READY_SEEN', tabId }).catch(() => {});
        }
        row.hidden = formats.length === 0;
        if (formats.length > 0 && (!stream || !stream.thumbnailUrl)
          && (result.thumbnailUrl || result.previewUrl || result.title)) {
          const host = parent.classList.contains('extracted-media-card')
            ? parent.parentElement ?? parent
            : parent;
          const existingPreview = host.querySelector('.extracted-media-card');
          const pageUrl = (await browser.tabs.get(tabId)).url ?? '';
          const previewCard = createMediaCard(
            mediaCardFromExtraction(result, pageUrl, stream?.title || 'Video preview'),
            (thumbnail, title, previewUrl) => enableThumbnailPreview(thumbnail, title, previewUrl, requestId, tabId),
          );
          previewCard.classList.add('extracted-media-card');
          if (existingPreview) existingPreview.replaceWith(previewCard);
          else status.before(previewCard);
          previewCard.append(status, row);
          const thumbnail = previewCard.querySelector<HTMLElement>('.thumb-wrap');
          if (thumbnail) {
            ensureThumbnailProgress(requestId, thumbnail, applyOperationStage);
          }
        }
        if (stream && stream.protocol !== 'direct' && result.previewUrl) {
          const thumbnail = findThumbnail();
          if (thumbnail) {
            enableThumbnailPreview(thumbnail, result.title || stream.title, result.previewUrl, requestId, tabId);
            ensureThumbnailProgress(requestId, thumbnail, applyOperationStage);
          }
        }
        quality.replaceChildren(...formats.map((format) => new Option(format.label, format.sourceRef)));
        const maxCap = maxHeightForQualityCap(currentPreferences.preferredQualityCap);
        const defaultFormat = requestOutput === 'mp4'
          ? (maxCap !== undefined
              ? formats.find((format) => format.height !== undefined && format.height <= maxCap)
              : undefined) ?? formats[0]
          : formats[0];
        if (defaultFormat) quality.value = defaultFormat.sourceRef;
        setStatus(formats.length ? '' : 'No downloadable formats found.');
        if (formats.length === 0) retryAllowed = false;
      } else {
        setStatus('');
        const selected = formats.find((format) => format.sourceRef === quality.value) ?? formats[0];
        if (!selected) throw new Error('Inspect the page to load available formats first.');
        updateOperation({ type: 'download' });
        const thumbnail = findThumbnail();
        if (thumbnail) {
          updateThumbnailProgress(ensureThumbnailProgress(requestId, thumbnail, applyOperationStage), undefined);
        }
        const result = await browser.runtime.sendMessage({
          type: 'DOWNLOAD_EXTRACTED', requestId, tabId, output: requestOutput, sourceRef: selected.sourceRef,
        } satisfies ExtensionMessage) as ExtensionMessage;
        if (result.type !== 'DOWNLOAD_EXTRACTED_RESULT' || !result.ok) {
          clearThumbnailProgress(requestId);
          canRetryWithSession = result.type === 'DOWNLOAD_EXTRACTED_RESULT'
            && ['network-error', 'authentication-required', 'challenge-required'].includes(result.errorCode ?? '');
          retryAllowed = result.type !== 'DOWNLOAD_EXTRACTED_RESULT'
            || result.errorRetryable !== false
            || canRetryWithSession;
          formats = [];
          quality.replaceChildren(new Option('Best available', ''));
          throw new Error(result.type === 'DOWNLOAD_EXTRACTED_RESULT' ? result.error : 'Could not start the download.');
        }
        clearThumbnailProgress(requestId);
        updateOperation({ type: 'completed' });
        setStatus('Download sent to Firefox.', 'success');
      }
    } catch (error) {
      clearThumbnailProgress(requestId);
      const failureMessage = cancelRequested
        ? 'Extraction cancelled.'
        : error instanceof Error
          ? error.message
          : String(error);
      if (cancelRequested) {
        formats = [];
        quality.replaceChildren(new Option('Best available', ''));
        updateOperation({ type: 'cancelled' });
      } else {
        updateOperation({ type: 'failed', retryable: retryAllowed });
      }

      if (stream || formats.length > 0) {
        row.hidden = false;
        setStatus(failureMessage, cancelRequested ? 'neutral' : 'error');
        if (canRetryWithSession && !useBrowserCookies) {
          if (!sessionRetryButton) {
            sessionRetryButton = document.createElement('button');
            sessionRetryButton.type = 'button';
            sessionRetryButton.className = 'acorn-btn acorn-btn-ghost';
            sessionRetryButton.textContent = 'Retry with site session';
            sessionRetryButton.addEventListener('click', async () => {
              const action = sessionRetryButton;
              if (!action) return;
              action.disabled = true;
              try {
                const granted = await browser.permissions.request({ permissions: ['cookies'] });
                if (!granted) throw new Error('Session access was not granted.');
                useBrowserCookies = true;
                formats = [];
                action.remove();
                sessionRetryButton = null;
                button.click();
              } catch (permissionError) {
                setStatus(
                  permissionError instanceof Error
                    ? permissionError.message
                    : 'Session access was not granted.',
                  'error',
                );
                action.disabled = false;
              }
            });
          }
          status.after(sessionRetryButton);
        }
      } else {
        row.hidden = true;
        setStatus('');
        const emptyActions: HTMLElement[] = [];
        if (retryAllowed || cancelRequested) {
          const retryBtn = document.createElement('button');
          retryBtn.type = 'button';
          retryBtn.className = 'acorn-btn acorn-btn-secondary';
          retryBtn.append(
            createSvgIcon('0 0 16 16', ICON_RETRY_PATH, 'action-icon'),
            document.createTextNode(cancelRequested ? 'Inspect again' : 'Try again'),
          );
          retryBtn.addEventListener('click', () => {
            emptyFailureNode?.remove();
            emptyFailureNode = null;
            button.click();
          });
          emptyActions.push(retryBtn);
        }
        if (canRetryWithSession && !useBrowserCookies) {
          const sessionBtn = document.createElement('button');
          sessionBtn.type = 'button';
          sessionBtn.className = 'acorn-btn acorn-btn-ghost';
          sessionBtn.textContent = 'Retry with site session';
          sessionBtn.addEventListener('click', async () => {
            sessionBtn.disabled = true;
            try {
              const granted = await browser.permissions.request({ permissions: ['cookies'] });
              if (!granted) throw new Error('Session access was not granted.');
              useBrowserCookies = true;
              emptyFailureNode?.remove();
              emptyFailureNode = null;
              button.click();
            } catch (permissionError) {
              setStatus(
                permissionError instanceof Error
                  ? permissionError.message
                  : 'Session access was not granted.',
                'error',
              );
              sessionBtn.disabled = false;
            }
          });
          emptyActions.push(sessionBtn);
        }
        emptyFailureNode?.remove();
        const card = document.createElement('div');
        card.className = 'empty-panel-state';
        const iconBox = document.createElement('div');
        iconBox.className = 'empty-panel-icon';
        iconBox.setAttribute('aria-hidden', 'true');
        iconBox.appendChild(createSvgIcon('0 0 16 16', ICON_INFO_PATH, ''));
        const heading = document.createElement('p');
        heading.className = 'empty-panel-title';
        heading.textContent = cancelRequested
          ? 'Inspection stopped'
          : retryAllowed
            ? 'Could not extract media'
            : 'No downloadable media';
        const desc = document.createElement('p');
        desc.className = 'empty-panel-desc';
        desc.textContent = failureMessage;
        card.append(iconBox, heading, desc);
        if (emptyActions.length > 0) {
          const actionsRow = document.createElement('div');
          actionsRow.className = 'empty-panel-actions';
          actionsRow.append(...emptyActions);
          card.appendChild(actionsRow);
        }
        emptyFailureNode = card;
        status.before(card);
      }
    } finally {
      cancelRequested = false;
      disposeLoadingFeedback?.();
      disposeLoadingFeedback = undefined;
      status.classList.remove('is-loading');
      updateOperation();
    }
  });
  row.append(output, quality, button);
  parent.append(status, row);
  if (activity?.downloading && activity.requestId) {
    const thumbnail = findThumbnail();
    if (thumbnail) {
      const nodes = ensureThumbnailProgress(activity.requestId, thumbnail, applyOperationStage);
      updateThumbnailProgress(nodes, activity.percent && activity.percent > 0 ? activity.percent : undefined);
    }
  }
  if (!stream && !activity) {
    // Inspect in the background so the first user click starts the download.
    queueMicrotask(() => { if (button.isConnected) button.click(); });
  }
  if (stream) {
    progressNodes.set(stream.id, {
      applyProgress: (progress) => {
        activeDownloadJobId = progress.jobId;
        if (
          progress.phase === 'completed' ||
          progress.phase === 'failed' ||
          progress.phase === 'cancelled'
        ) {
          cancelRequested = false;
          activeDownloadJobId = undefined;
        } else {
          const thumbnail = findThumbnail();
          if (thumbnail) {
            ensureThumbnailProgress(stream.id, thumbnail);
          }
        }
        updateOperation({ type: 'progress', phase: progress.phase });
        if (progress.phase === 'completed') {
          setStatus('Download sent to Firefox.', 'success');
        } else if (progress.phase === 'cancelled') {
          setStatus('Download cancelled.');
        } else if (progress.phase === 'failed') {
          setStatus(progress.error || 'Download failed. You can retry.', 'error');
        } else {
          setStatus('');
        }
      },
    });
    const thumbnail = findThumbnail();
    if (thumbnail) {
      ensureThumbnailProgress(stream.id, thumbnail);
    }
  }
}

function renderStreams(streams: DetectedStream[]): void {
  if (!streamsContainer) {
    return;
  }

  progressNodes.clear();
  extractionProgressNodes.clear();
  streamsContainer.replaceChildren();
  stopThumbnailPreview(activePreview);

  if (streams.length === 0) {
    void renderEmptyState();
    return;
  }

  for (const stream of streams) {
    const activeDownload = latestActiveDownloads.get(stream.id);
    const row = createMediaCard(
      mediaCardFromStream(stream),
      (thumbnail, title, previewUrl) =>
        enableThumbnailPreview(thumbnail, title, previewUrl, undefined, stream.tabId, stream),
    );

    appendDownloadControls(row, stream, { activeProgress: activeDownload });

    streamsContainer.appendChild(row);
    if (activeDownload) {
      applyProgress(activeDownload);
    }
  }
}

function applyProgress(progress: DownloadProgress): void {
  const nodes = progressNodes.get(progress.streamId);
  nodes?.applyProgress(progress);
  const thumbnailProgress = extractionProgressNodes.get(progress.streamId);
  if (thumbnailProgress) {
    const hasProgress = progress.completedSegments > 0 || progress.bytesLoaded > 0 || progress.percent > 0;
    updateThumbnailProgress(thumbnailProgress, hasProgress ? progress.percent : undefined);
    if (progress.phase === 'completed' || progress.phase === 'failed' || progress.phase === 'cancelled') {
      clearThumbnailProgress(progress.streamId);
    }
  }
}

const popupSession = new PopupSession({
  open: async (tabId) => {
    await browser.runtime.sendMessage({ type: 'POPUP_OPEN', tabId });
  },
  load: async (tabId) => {
    const response = await browser.runtime.sendMessage({ type: 'GET_STREAMS', tabId }) as ExtensionMessage;
    if (response.type !== 'STREAMS_LIST') throw new Error('Could not load media from this page.');
    latestActiveDownloads = new Map(
      (response.activeDownloads ?? []).map((progress) => [progress.streamId, progress]),
    );
    return response.streams;
  },
  close: (tabId) => {
    void browser.runtime.sendMessage({ type: 'POPUP_CLOSED', tabId }).catch(() => {});
  },
  render: renderStreams,
  reportError: (error) => {
    if (!streamsContainer) return;
    const message = document.createElement('p');
    message.className = 'extract-status';
    message.setAttribute('role', 'status');
    message.textContent = error instanceof Error ? error.message : 'Could not load media from this page.';
    streamsContainer.replaceChildren(message);
  },
});

window.addEventListener('pagehide', () => popupSession.close());

browser.runtime.onMessage.addListener((rawMessage: unknown) => {
  const message = rawMessage as ExtensionMessage;
  if (message.type === 'DOWNLOAD_PROGRESS') {
    applyProgress(message.progress);
  } else if (message.type === 'EXTRACTION_PROGRESS') {
    const thumbnailProgress = extractionProgressNodes.get(message.requestId);
    if (thumbnailProgress) {
      thumbnailProgress.applyStage?.(message.stage);
      updateThumbnailProgress(thumbnailProgress, message.percent && message.percent > 0 ? message.percent : undefined);
      if (message.stage === 'completed' || message.stage === 'failed' || message.stage === 'cancelled') {
        clearThumbnailProgress(message.requestId);
      }
    }
  }
  return undefined;
});

async function refresh(): Promise<void> {
  currentPreferences = await loadPreferences();
  if (currentPreferences.useSessionCookiesByDefault) {
    try {
      defaultUseBrowserCookies = await browser.permissions.contains({ permissions: ['cookies'] });
    } catch {
      defaultUseBrowserCookies = false;
    }
  } else {
    defaultUseBrowserCookies = false;
  }
  const tabId = await getActiveTabId();
  if (tabId === null) {
    renderStreams([]);
    return;
  }
  await popupSession.refresh(tabId);
}

settingsBtn?.addEventListener('click', () => {
  void browser.runtime.openOptionsPage().catch(() => {
    void browser.tabs.create({ url: browser.runtime.getURL('settings.html') });
  });
});

refreshBtn?.addEventListener('click', async () => {
  refreshBtn.disabled = true;
  refreshBtn.classList.add('is-refreshing');
  try {
    await refresh();
  } finally {
    refreshBtn.disabled = false;
    refreshBtn.classList.remove('is-refreshing');
  }
});

void syncPopupThemeVariables();
void refresh();
