import {
  DEFAULT_UNFOXY_PREFERENCES,
  STORAGE_KEYS,
  type QualityCap,
  type UnfoxyPreferences,
} from '@unfoxy/shared';

const VALID_QUALITY_CAPS = new Set<QualityCap>(['best', '1080', '720', '480']);

/**
 * Validates and fills partial or imported preference objects against defaults.
 */
export function normalizePreferences(raw: unknown): UnfoxyPreferences {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const rawMinKb = typeof input.minDirectMediaKb === 'number' ? input.minDirectMediaKb : Number.NaN;
  const minDirectMediaKb =
    Number.isFinite(rawMinKb) && rawMinKb >= 0 && rawMinKb <= 10_240
      ? Math.round(rawMinKb)
      : DEFAULT_UNFOXY_PREFERENCES.minDirectMediaKb;

  return {
    defaultOutput: input.defaultOutput === 'mp3' ? 'mp3' : DEFAULT_UNFOXY_PREFERENCES.defaultOutput,
    preferredQualityCap:
      typeof input.preferredQualityCap === 'string' && VALID_QUALITY_CAPS.has(input.preferredQualityCap as QualityCap)
        ? (input.preferredQualityCap as QualityCap)
        : DEFAULT_UNFOXY_PREFERENCES.preferredQualityCap,
    minDirectMediaKb,
    enableBlobHook:
      typeof input.enableBlobHook === 'boolean'
        ? input.enableBlobHook
        : DEFAULT_UNFOXY_PREFERENCES.enableBlobHook,
    showBadgeCount:
      typeof input.showBadgeCount === 'boolean'
        ? input.showBadgeCount
        : DEFAULT_UNFOXY_PREFERENCES.showBadgeCount,
    promptSaveAs:
      typeof input.promptSaveAs === 'boolean'
        ? input.promptSaveAs
        : DEFAULT_UNFOXY_PREFERENCES.promptSaveAs,
    preferredMuxer:
      input.preferredMuxer === 'passthrough' ? 'passthrough' : DEFAULT_UNFOXY_PREFERENCES.preferredMuxer,
    enableExperimentalExtractor:
      typeof input.enableExperimentalExtractor === 'boolean'
        ? input.enableExperimentalExtractor
        : DEFAULT_UNFOXY_PREFERENCES.enableExperimentalExtractor,
    useSessionCookiesByDefault:
      typeof input.useSessionCookiesByDefault === 'boolean'
        ? input.useSessionCookiesByDefault
        : DEFAULT_UNFOXY_PREFERENCES.useSessionCookiesByDefault,
  };
}

export function maxHeightForQualityCap(cap: QualityCap): number | undefined {
  switch (cap) {
    case '1080':
      return 1080;
    case '720':
      return 720;
    case '480':
      return 480;
    case 'best':
      return undefined;
  }
}

export async function loadPreferences(): Promise<UnfoxyPreferences> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEYS.PREFERENCES);
    return normalizePreferences(result[STORAGE_KEYS.PREFERENCES]);
  } catch {
    return { ...DEFAULT_UNFOXY_PREFERENCES };
  }
}

export async function savePreferences(partial: Partial<UnfoxyPreferences>): Promise<UnfoxyPreferences> {
  const current = await loadPreferences();
  const next = normalizePreferences({ ...current, ...partial });
  await browser.storage.local.set({ [STORAGE_KEYS.PREFERENCES]: next });
  void browser.runtime.sendMessage({ type: 'PREFERENCES_UPDATED', preferences: next }).catch(() => {});
  return next;
}

export async function resetPreferences(): Promise<UnfoxyPreferences> {
  const next = { ...DEFAULT_UNFOXY_PREFERENCES };
  await browser.storage.local.set({ [STORAGE_KEYS.PREFERENCES]: next });
  void browser.runtime.sendMessage({ type: 'PREFERENCES_UPDATED', preferences: next }).catch(() => {});
  return next;
}
