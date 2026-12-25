import { describe, expect, it } from 'vitest';
import { EXTENSION_NAME, MANIFEST_EXTENSIONS, type ExtensionMessage } from './index.js';

describe('@unfoxy/shared', () => {
  it('exports extension constants and typed message contracts', () => {
    expect(EXTENSION_NAME).toBe('Unfoxy');
    expect(MANIFEST_EXTENSIONS).toEqual(['.m3u8', '.mpd']);

    const msg: ExtensionMessage = { type: 'GET_STREAMS', tabId: 42 };
    expect(msg.tabId).toBe(42);
  });
});
