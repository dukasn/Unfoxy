import { describe, expect, it } from 'vitest';
import { isPublicWebUrl, resolveEmptyTabView } from './popup-view-state.js';

describe('popup-view-state', () => {
  it('detects internal Firefox pages, extension URLs, and missing URLs cleanly', () => {
    expect(isPublicWebUrl(undefined)).toBe(false);
    expect(isPublicWebUrl('about:newtab')).toBe(false);
    expect(isPublicWebUrl('about:debugging#/runtime/this-firefox')).toBe(false);
    expect(isPublicWebUrl('moz-extension://uuid/popup.html')).toBe(false);
    expect(isPublicWebUrl('file:///home/user/video.mp4')).toBe(false);
    expect(isPublicWebUrl('https://www.youtube.com/watch?v=1')).toBe(true);
    expect(isPublicWebUrl('http://localhost:8080/')).toBe(true);
  });

  it('returns dedicated empty states instead of extraction controls when no public page or permission exists', () => {
    expect(resolveEmptyTabView({ tabUrl: 'about:newtab', hasWebsiteAccess: true })).toMatchObject({
      kind: 'no-public-page',
      title: 'No web page open',
    });

    expect(resolveEmptyTabView({ tabUrl: undefined, hasWebsiteAccess: false })).toMatchObject({
      kind: 'no-public-page',
    });

    expect(
      resolveEmptyTabView({ tabUrl: 'https://example.org/watch', hasWebsiteAccess: false }),
    ).toMatchObject({
      kind: 'permission-required',
      title: 'Website access needed',
    });

    expect(
      resolveEmptyTabView({ tabUrl: 'https://example.org/watch', hasWebsiteAccess: true }),
    ).toMatchObject({
      kind: 'inspect-page',
    });
  });
});
