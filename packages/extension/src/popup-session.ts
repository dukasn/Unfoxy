import type { DetectedStream } from '@unfoxy/shared';

export interface PopupSessionDependencies {
  open(tabId: number): Promise<void>;
  load(tabId: number): Promise<DetectedStream[]>;
  close(tabId: number): void;
  render(streams: DetectedStream[]): void;
  reportError(error: unknown): void;
}

/** Coordinates popup startup and prevents late async responses from repainting a closed popup. */
export class PopupSession {
  private generation = 0;
  private activeTabId: number | null = null;

  constructor(private readonly dependencies: PopupSessionDependencies) {}

  async refresh(tabId: number): Promise<void> {
    const generation = ++this.generation;
    if (this.activeTabId !== null && this.activeTabId !== tabId) this.dependencies.close(this.activeTabId);
    this.activeTabId = tabId;
    try {
      await this.dependencies.open(tabId);
      if (!this.isCurrent(generation, tabId)) return;
      const streams = await this.dependencies.load(tabId);
      if (this.isCurrent(generation, tabId)) this.dependencies.render(streams);
    } catch (error) {
      if (this.isCurrent(generation, tabId)) this.dependencies.reportError(error);
    }
  }

  close(): void {
    ++this.generation;
    const tabId = this.activeTabId;
    this.activeTabId = null;
    if (tabId !== null) this.dependencies.close(tabId);
  }

  private isCurrent(generation: number, tabId: number): boolean {
    return generation === this.generation && tabId === this.activeTabId;
  }
}
