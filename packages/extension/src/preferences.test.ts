import { describe, expect, it } from 'vitest';
import { DEFAULT_UNFOXY_PREFERENCES } from '@unfoxy/shared';
import { maxHeightForQualityCap, normalizePreferences } from './preferences.js';

describe('normalizePreferences', () => {
  it('returns defaults for null or invalid input', () => {
    expect(normalizePreferences(null)).toEqual(DEFAULT_UNFOXY_PREFERENCES);
    expect(
      normalizePreferences({
        defaultOutput: 'wav',
        preferredQualityCap: '4k',
        minDirectMediaKb: -20,
        preferredMuxer: 'mp4box',
        showBadgeCount: 'yes',
      }),
    ).toEqual(DEFAULT_UNFOXY_PREFERENCES);
  });

  it('preserves valid fields and merges missing keys with defaults', () => {
    expect(
      normalizePreferences({
        defaultOutput: 'mp3',
        preferredQualityCap: '720',
        minDirectMediaKb: 512,
        enableBlobHook: false,
        showBadgeCount: false,
        promptSaveAs: false,
        preferredMuxer: 'passthrough',
        enableExperimentalExtractor: false,
        useSessionCookiesByDefault: true,
      }),
    ).toEqual({
      defaultOutput: 'mp3',
      preferredQualityCap: '720',
      minDirectMediaKb: 512,
      enableBlobHook: false,
      showBadgeCount: false,
      promptSaveAs: false,
      preferredMuxer: 'passthrough',
      enableExperimentalExtractor: false,
      useSessionCookiesByDefault: true,
    });
  });

  it('maps quality cap values to numeric height bounds', () => {
    expect(maxHeightForQualityCap('best')).toBeUndefined();
    expect(maxHeightForQualityCap('1080')).toBe(1080);
    expect(maxHeightForQualityCap('720')).toBe(720);
    expect(maxHeightForQualityCap('480')).toBe(480);
  });
});
