import { isJspiAvailable } from '@unfoxy/extractor-wasm';
import type { QualityCap, UnfoxyPreferences } from '@unfoxy/shared';
import {
  loadPreferences,
  normalizePreferences,
  resetPreferences,
  savePreferences,
} from './preferences.js';
import { syncPopupThemeVariables } from './theme.js';

const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#settings-nav .nova-nav-item'));
const sections = Array.from(document.querySelectorAll<HTMLElement>('.nova-section'));
const searchInput = document.getElementById('settings-search') as HTMLInputElement | null;
const searchEmpty = document.getElementById('search-empty');
const toastNode = document.getElementById('settings-toast');

const minKbSelect = document.getElementById('pref-min-kb') as HTMLSelectElement | null;
const blobHookToggle = document.getElementById('pref-blob-hook') as HTMLInputElement | null;
const badgeCountToggle = document.getElementById('pref-badge-count') as HTMLInputElement | null;
const defaultOutputSelect = document.getElementById('pref-default-output') as HTMLSelectElement | null;
const qualityCapSelect = document.getElementById('pref-quality-cap') as HTMLSelectElement | null;
const saveAsToggle = document.getElementById('pref-save-as') as HTMLInputElement | null;
const muxerSelect = document.getElementById('pref-muxer') as HTMLSelectElement | null;
const experimentalExtractorToggle = document.getElementById('pref-experimental-extractor') as HTMLInputElement | null;
const sessionCookiesToggle = document.getElementById('pref-session-cookies') as HTMLInputElement | null;

const clearStreamsBtn = document.getElementById('clear-streams-btn') as HTMLButtonElement | null;
const toggleCookiesPermBtn = document.getElementById('toggle-cookies-perm-btn') as HTMLButtonElement | null;
const grantHostsBtn = document.getElementById('grant-hosts-btn') as HTMLButtonElement | null;
const exportPrefsBtn = document.getElementById('export-prefs-btn') as HTMLButtonElement | null;
const importPrefsBtn = document.getElementById('import-prefs-btn') as HTMLButtonElement | null;
const importPrefsInput = document.getElementById('import-prefs-input') as HTMLInputElement | null;
const resetPrefsBtn = document.getElementById('reset-prefs-btn') as HTMLButtonElement | null;

let activeSection = 'general';
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showToast(message: string): void {
  if (!toastNode) return;
  toastNode.textContent = message;
  toastNode.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastNode.hidden = true;
  }, 2400);
}

function selectSection(sectionId: string): void {
  activeSection = sectionId;
  for (const btn of navButtons) {
    btn.classList.toggle('is-active', btn.dataset.section === sectionId);
  }
  applySearchFilter(searchInput?.value ?? '');
}

function applySearchFilter(rawQuery: string): void {
  const query = rawQuery.trim().toLowerCase();
  let visibleCards = 0;

  for (const section of sections) {
    const cards = Array.from(section.querySelectorAll<HTMLElement>('[data-search-card]'));
    if (!query) {
      section.hidden = section.dataset.section !== activeSection;
      for (const card of cards) {
        card.hidden = false;
        for (const item of card.querySelectorAll<HTMLElement>('[data-search-text]')) {
          item.hidden = false;
        }
      }
      continue;
    }

    let sectionHasMatch = false;
    for (const card of cards) {
      const items = Array.from(card.querySelectorAll<HTMLElement>('[data-search-text]'));
      let cardHasMatch = false;
      for (const item of items) {
        const text = `${item.dataset.searchText ?? ''} ${item.textContent ?? ''}`.toLowerCase();
        const match = text.includes(query);
        item.hidden = !match;
        if (match) cardHasMatch = true;
      }
      card.hidden = !cardHasMatch;
      if (cardHasMatch) {
        sectionHasMatch = true;
        visibleCards += 1;
      }
    }
    section.hidden = !sectionHasMatch;
  }

  if (searchEmpty) {
    searchEmpty.hidden = !query || visibleCards > 0;
  }
}

function renderPreferences(prefs: UnfoxyPreferences): void {
  if (minKbSelect) {
    const val = String(prefs.minDirectMediaKb);
    if (!Array.from(minKbSelect.options).some((opt) => opt.value === val)) {
      minKbSelect.add(new Option(`${val} KB`, val));
    }
    minKbSelect.value = val;
  }
  if (blobHookToggle) blobHookToggle.checked = prefs.enableBlobHook;
  if (badgeCountToggle) badgeCountToggle.checked = prefs.showBadgeCount;
  if (defaultOutputSelect) defaultOutputSelect.value = prefs.defaultOutput;
  if (qualityCapSelect) qualityCapSelect.value = prefs.preferredQualityCap;
  if (saveAsToggle) saveAsToggle.checked = prefs.promptSaveAs;
  if (muxerSelect) muxerSelect.value = prefs.preferredMuxer;
  if (experimentalExtractorToggle) experimentalExtractorToggle.checked = prefs.enableExperimentalExtractor;
  if (sessionCookiesToggle) sessionCookiesToggle.checked = prefs.useSessionCookiesByDefault;
}

async function refreshPermissionsUI(): Promise<void> {
  const cookiesDot = document.getElementById('cookies-perm-dot');
  const cookiesSub = document.getElementById('cookies-perm-sub');
  const hostDot = document.getElementById('host-perm-dot');
  const hostSub = document.getElementById('host-perm-sub');

  let hasCookies = false;
  let hasHosts = true;
  try {
    hasCookies = await browser.permissions.contains({ permissions: ['cookies'] });
    hasHosts = await browser.permissions.contains({ origins: ['<all_urls>'] });
  } catch {
    // Fallback to safe defaults if permissions API fails.
  }

  cookiesDot?.classList.toggle('is-ok', hasCookies);
  if (cookiesSub) {
    cookiesSub.textContent = hasCookies
      ? 'Granted — Unfoxy can read session cookies for authenticated tabs when enabled'
      : 'Not granted — optional permission only requested when session extraction is enabled';
  }
  if (toggleCookiesPermBtn) {
    toggleCookiesPermBtn.textContent = hasCookies ? 'Revoke access' : 'Grant access';
    toggleCookiesPermBtn.dataset.granted = hasCookies ? '1' : '0';
  }

  hostDot?.classList.toggle('is-ok', hasHosts);
  if (hostSub) {
    hostSub.textContent = hasHosts
      ? 'Granted (<all_urls>) · Zero telemetry · Local processing only'
      : 'Website access is restricted in Firefox — allow access to detect media streams';
  }
  if (grantHostsBtn) {
    grantHostsBtn.hidden = hasHosts;
  }
}

function populateStaticDiagnostics(): void {
  const jspiLabel = document.getElementById('jspi-status-label');
  const engineDot = document.getElementById('engine-status-dot');
  const engineTitle = document.getElementById('engine-status-title');
  const jspiReady = isJspiAvailable();
  if (jspiLabel) {
    jspiLabel.textContent = jspiReady ? 'WebAssembly JSPI active' : 'WebAssembly JSPI unavailable';
  }
  if (engineDot) {
    engineDot.classList.toggle('is-ok', jspiReady);
  }
  if (engineTitle && !jspiReady) {
    engineTitle.textContent = 'Core sniffer active (site extractor requires JSPI)';
  }

  const manifest = browser.runtime.getManifest();
  const aboutTitle = document.getElementById('about-version-title');
  const aboutSub = document.getElementById('about-version-sub');
  const geckoId = (manifest.browser_specific_settings as { gecko?: { id?: string } } | undefined)?.gecko?.id;
  if (aboutTitle) {
    aboutTitle.textContent = `${manifest.name} v${manifest.version}`;
  }
  if (aboutSub) {
    aboutSub.textContent = geckoId
      ? `${geckoId} · MIT License · Eduardo M. Santos`
      : 'MIT License · Eduardo M. Santos';
  }
}

async function updatePref(patch: Partial<UnfoxyPreferences>, label = 'Saved'): Promise<void> {
  const next = await savePreferences(patch);
  renderPreferences(next);
  showToast(label);
}

for (const btn of navButtons) {
  btn.addEventListener('click', () => {
    if (searchInput && searchInput.value) searchInput.value = '';
    selectSection(btn.dataset.section || 'general');
  });
}

for (const jump of document.querySelectorAll<HTMLElement>('[data-jump-section]')) {
  jump.addEventListener('click', () => {
    if (searchInput && searchInput.value) searchInput.value = '';
    selectSection(jump.dataset.jumpSection || 'general');
  });
}

searchInput?.addEventListener('input', () => {
  applySearchFilter(searchInput.value);
});

minKbSelect?.addEventListener('change', () => {
  void updatePref({ minDirectMediaKb: Number(minKbSelect.value) });
});
blobHookToggle?.addEventListener('change', () => {
  void updatePref({ enableBlobHook: blobHookToggle.checked });
});
badgeCountToggle?.addEventListener('change', () => {
  void updatePref({ showBadgeCount: badgeCountToggle.checked });
});
defaultOutputSelect?.addEventListener('change', () => {
  void updatePref({ defaultOutput: defaultOutputSelect.value as 'mp4' | 'mp3' });
});
qualityCapSelect?.addEventListener('change', () => {
  void updatePref({ preferredQualityCap: qualityCapSelect.value as QualityCap });
});
saveAsToggle?.addEventListener('change', () => {
  void updatePref({ promptSaveAs: saveAsToggle.checked });
});
muxerSelect?.addEventListener('change', () => {
  void updatePref({ preferredMuxer: muxerSelect.value as 'ffmpeg-wasm' | 'passthrough' });
});
experimentalExtractorToggle?.addEventListener('change', () => {
  void updatePref({ enableExperimentalExtractor: experimentalExtractorToggle.checked });
});
sessionCookiesToggle?.addEventListener('change', async () => {
  if (sessionCookiesToggle.checked) {
    try {
      const granted = await browser.permissions.request({ permissions: ['cookies'] });
      if (!granted) {
        sessionCookiesToggle.checked = false;
        showToast('Cookie permission declined');
        return;
      }
      await refreshPermissionsUI();
    } catch {
      sessionCookiesToggle.checked = false;
      return;
    }
  }
  void updatePref({ useSessionCookiesByDefault: sessionCookiesToggle.checked });
});

clearStreamsBtn?.addEventListener('click', async () => {
  clearStreamsBtn.disabled = true;
  try {
    await browser.runtime.sendMessage({ type: 'CLEAR_ALL_STREAMS' });
    showToast('Stream cache cleared');
  } finally {
    clearStreamsBtn.disabled = false;
  }
});

toggleCookiesPermBtn?.addEventListener('click', async () => {
  const granted = toggleCookiesPermBtn.dataset.granted === '1';
  if (granted) {
    await browser.permissions.remove({ permissions: ['cookies'] });
    await updatePref({ useSessionCookiesByDefault: false }, 'Cookie access revoked');
  } else {
    const ok = await browser.permissions.request({ permissions: ['cookies'] });
    showToast(ok ? 'Cookie access granted' : 'Cookie request cancelled');
  }
  await refreshPermissionsUI();
});

grantHostsBtn?.addEventListener('click', async () => {
  const ok = await browser.permissions.request({ origins: ['<all_urls>'] });
  showToast(ok ? 'Website access granted' : 'Permission request cancelled');
  await refreshPermissionsUI();
});

exportPrefsBtn?.addEventListener('click', async () => {
  const prefs = await loadPreferences();
  const blob = new Blob([`${JSON.stringify(prefs, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'unfoxy-preferences.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  showToast('Exported preferences');
});

importPrefsBtn?.addEventListener('click', () => {
  importPrefsInput?.click();
});

importPrefsInput?.addEventListener('change', async () => {
  const file = importPrefsInput.files?.[0];
  importPrefsInput.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()) as unknown;
    const normalized = normalizePreferences(parsed);
    await savePreferences(normalized);
    renderPreferences(normalized);
    showToast('Imported preferences');
  } catch {
    showToast('Invalid JSON file');
  }
});

resetPrefsBtn?.addEventListener('click', async () => {
  const defaults = await resetPreferences();
  renderPreferences(defaults);
  showToast('Reset to defaults');
});

async function init(): Promise<void> {
  void syncPopupThemeVariables();
  populateStaticDiagnostics();
  selectSection(activeSection);
  const [prefs] = await Promise.all([loadPreferences(), refreshPermissionsUI()]);
  renderPreferences(prefs);
}

void init();
