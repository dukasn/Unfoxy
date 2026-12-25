import type { ManifestFormat } from '@unfoxy/shared';

export interface StoredBlobManifest {
  blobUrl: string;
  pageUrl: string;
  format: ManifestFormat;
  rawText: string;
  createdAt: number;
}

/**
 * Bounded per-tab cache for dynamic `#EXTM3U` / `<MPD` manifests synthesized by
 * page scripts into `blob:` URLs before being fed to MSE players.
 */
export class BlobManifestRegistry {
  private readonly maxPerTab: number;
  private readonly byTab = new Map<number, Map<string, StoredBlobManifest>>();

  constructor(maxPerTab = 20) {
    this.maxPerTab = maxPerTab;
  }

  set(tabId: number, entry: StoredBlobManifest): void {
    let tabEntries = this.byTab.get(tabId);
    if (!tabEntries) {
      tabEntries = new Map();
      this.byTab.set(tabId, tabEntries);
    }
    tabEntries.delete(entry.blobUrl);
    tabEntries.set(entry.blobUrl, entry);
    while (tabEntries.size > this.maxPerTab) {
      const oldest = tabEntries.keys().next().value;
      if (oldest === undefined) break;
      tabEntries.delete(oldest);
    }
  }

  get(tabId: number, blobUrl: string): StoredBlobManifest | undefined {
    return this.byTab.get(tabId)?.get(blobUrl);
  }

  clearTab(tabId: number): void {
    this.byTab.delete(tabId);
  }
}
