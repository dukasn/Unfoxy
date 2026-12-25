export type CaptureLane = 'manifest' | 'direct';

export interface DeferredCaptureQueueOptions {
  maxManifestsPerTab?: number;
  maxDirectPerTab?: number;
}

interface TabCaptureBuckets {
  manifests: Map<string, () => void>;
  direct: Map<string, () => void>;
  sawFragments: boolean;
}

/**
 * Partitioned per-tab capture queue that prevents high-volume direct/segment
 * activity from evicting earlier manifest captures before the popup opens.
 */
export class DeferredCaptureQueue {
  private readonly maxManifestsPerTab: number;
  private readonly maxDirectPerTab: number;
  private readonly enabledTabs = new Set<number>();
  private readonly tabs = new Map<number, TabCaptureBuckets>();

  constructor(options: DeferredCaptureQueueOptions = {}) {
    this.maxManifestsPerTab = options.maxManifestsPerTab ?? 40;
    this.maxDirectPerTab = options.maxDirectPerTab ?? 25;
  }

  isEnabled(tabId: number): boolean {
    return this.enabledTabs.has(tabId);
  }

  disable(tabId: number): void {
    this.enabledTabs.delete(tabId);
  }

  markFragmentSeen(tabId: number): void {
    this.getBuckets(tabId).sawFragments = true;
  }

  hasSeenFragments(tabId: number): boolean {
    return this.tabs.get(tabId)?.sawFragments ?? false;
  }

  /**
   * Queues a deferred task when capture is inactive on `tabId`. Returns `true`
   * when buffered, or `false` if the tab is already active and should run live.
   */
  enqueue(tabId: number, lane: CaptureLane, key: string, task: () => void): boolean {
    if (this.enabledTabs.has(tabId)) {
      return false;
    }

    const buckets = this.getBuckets(tabId);
    const bucket = lane === 'manifest' ? buckets.manifests : buckets.direct;
    const limit = lane === 'manifest' ? this.maxManifestsPerTab : this.maxDirectPerTab;

    bucket.delete(key);
    bucket.set(key, task);
    while (bucket.size > limit) {
      const oldest = bucket.keys().next().value;
      if (oldest === undefined) break;
      bucket.delete(oldest);
    }
    return true;
  }

  /**
   * Enables live capture on `tabId` and returns buffered tasks ordered with
   * manifests first so segment maps populate before direct candidates run.
   */
  enable(tabId: number): Array<() => void> {
    this.enabledTabs.add(tabId);
    const buckets = this.tabs.get(tabId);
    if (!buckets) {
      return [];
    }

    const ordered = [...buckets.manifests.values(), ...buckets.direct.values()];
    buckets.manifests.clear();
    buckets.direct.clear();
    return ordered;
  }

  clearTab(tabId: number): void {
    this.enabledTabs.delete(tabId);
    this.tabs.delete(tabId);
  }

  stats(tabId: number): { manifests: number; direct: number; enabled: boolean; sawFragments: boolean } {
    const buckets = this.tabs.get(tabId);
    return {
      manifests: buckets?.manifests.size ?? 0,
      direct: buckets?.direct.size ?? 0,
      enabled: this.enabledTabs.has(tabId),
      sawFragments: buckets?.sawFragments ?? false,
    };
  }

  private getBuckets(tabId: number): TabCaptureBuckets {
    let buckets = this.tabs.get(tabId);
    if (!buckets) {
      buckets = { manifests: new Map(), direct: new Map(), sawFragments: false };
      this.tabs.set(tabId, buckets);
    }
    return buckets;
  }
}
