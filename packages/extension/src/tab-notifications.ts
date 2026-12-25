/** Owns per-tab unread state so badge transitions stay consistent across message handlers. */
export class TabNotifications {
  private readonly states = new Map<number, { popupOpen: boolean; unreadStreams: boolean; extractionReady: boolean }>();

  popupOpened(tabId: number): void {
    const state = this.state(tabId);
    state.popupOpen = true;
    state.unreadStreams = false;
  }

  popupClosed(tabId: number): void { this.state(tabId).popupOpen = false; }

  streamsChanged(tabId: number, count: number, markUnread = false): void {
    if (markUnread && count > 0 && !this.state(tabId).popupOpen) this.state(tabId).unreadStreams = true;
  }

  extractionReady(tabId: number): void { this.state(tabId).extractionReady = true; }
  extractionSeen(tabId: number): void { this.state(tabId).extractionReady = false; }

  clearStreams(tabId: number): void { this.state(tabId).unreadStreams = false; }

  badgeText(tabId: number, streamCount: number): string {
    const state = this.state(tabId);
    if (streamCount > 0 && state.unreadStreams) return String(streamCount);
    return state.extractionReady ? '✓' : '';
  }

  removeTab(tabId: number): void { this.states.delete(tabId); }

  private state(tabId: number): { popupOpen: boolean; unreadStreams: boolean; extractionReady: boolean } {
    let state = this.states.get(tabId);
    if (!state) {
      state = { popupOpen: false, unreadStreams: false, extractionReady: false };
      this.states.set(tabId, state);
    }
    return state;
  }
}
