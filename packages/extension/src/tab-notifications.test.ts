import { describe, expect, it } from 'vitest';
import { TabNotifications } from './tab-notifications.js';

describe('TabNotifications', () => {
  it('marks new streams unread only while the popup is closed and clears them on open', () => {
    const notifications = new TabNotifications();
    notifications.streamsChanged(3, 2, true);
    expect(notifications.badgeText(3, 2)).toBe('2');
    notifications.popupOpened(3);
    expect(notifications.badgeText(3, 2)).toBe('');
    notifications.streamsChanged(3, 3, true);
    expect(notifications.badgeText(3, 3)).toBe('');
  });

  it('uses extraction-ready as a lower-priority badge and cleans all state per tab', () => {
    const notifications = new TabNotifications();
    notifications.extractionReady(7);
    expect(notifications.badgeText(7, 0)).toBe('✓');
    notifications.streamsChanged(7, 1, true);
    expect(notifications.badgeText(7, 1)).toBe('1');
    notifications.extractionSeen(7);
    expect(notifications.badgeText(7, 1)).toBe('1');
    notifications.removeTab(7);
    expect(notifications.badgeText(7, 1)).toBe('');
  });
});
