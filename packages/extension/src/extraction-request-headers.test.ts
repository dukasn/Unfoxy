import { describe, expect, it } from 'vitest';
import { withExtractionRequestHeaders, type WebRequestHeader } from './extraction-request-headers.js';

const extensionBaseUrl = 'moz-extension://unfoxy-id/';
const sourceReferer = 'https://video.example.test/';
const workerOrigin = 'moz-extension://unfoxy-id/background.html';

describe('withExtractionRequestHeaders', () => {
  it('adds the source origin when no Referer exists', () => {
    expect(withExtractionRequestHeaders(workerOrigin, 'https://cdn.example.test/video.mp4', [], extensionBaseUrl, sourceReferer))
      .toEqual([{ name: 'Referer', value: sourceReferer }]);
  });

  it('replaces only a browser-generated extension referrer', () => {
    const headers: WebRequestHeader[] = [
      { name: 'Accept', value: 'video/*' },
      { name: 'Referer', value: `${extensionBaseUrl}worker.mjs` },
    ];
    expect(withExtractionRequestHeaders(workerOrigin, 'https://cdn.example.test/video.mp4', headers, extensionBaseUrl, sourceReferer))
      .toEqual([{ name: 'Accept', value: 'video/*' }, { name: 'Referer', value: sourceReferer }]);
  });

  it('maps the browser-generated extension Origin to the active page origin', () => {
    const headers: WebRequestHeader[] = [
      { name: 'Origin', value: extensionBaseUrl.slice(0, -1) },
      { name: 'Referer', value: `${extensionBaseUrl}worker.mjs` },
    ];
    expect(withExtractionRequestHeaders(workerOrigin, 'https://www.youtube.com/watch?v=sample', headers, extensionBaseUrl, sourceReferer))
      .toEqual([
        { name: 'Origin', value: 'https://video.example.test' },
        { name: 'Referer', value: sourceReferer },
      ]);
  });

  it('preserves an Origin supplied by the source site', () => {
    const headers: WebRequestHeader[] = [
      { name: 'Origin', value: 'https://api.video.example.test' },
      { name: 'Referer', value: `${extensionBaseUrl}worker.mjs` },
    ];
    expect(withExtractionRequestHeaders(workerOrigin, 'https://cdn.example.test/video.mp4', headers, extensionBaseUrl, sourceReferer))
      .toEqual([
        { name: 'Origin', value: 'https://api.video.example.test' },
        { name: 'Referer', value: sourceReferer },
      ]);
  });

  it('corrects an extension Origin without changing a source-site Referer', () => {
    const headers: WebRequestHeader[] = [
      { name: 'Origin', value: extensionBaseUrl.slice(0, -1) },
      { name: 'Referer', value: 'https://video.example.test/watch/1' },
    ];
    expect(withExtractionRequestHeaders(workerOrigin, 'https://cdn.example.test/video.mp4', headers, extensionBaseUrl, sourceReferer))
      .toEqual([
        { name: 'Referer', value: 'https://video.example.test/watch/1' },
        { name: 'Origin', value: 'https://video.example.test' },
      ]);
  });

  it('recognizes an extension Origin when Firefox reports a page initiator', () => {
    const headers: WebRequestHeader[] = [
      { name: 'Origin', value: extensionBaseUrl.slice(0, -1) },
      { name: 'Referer', value: 'https://video.example.test/watch/1' },
    ];
    expect(withExtractionRequestHeaders('https://video.example.test/watch/1', 'https://cdn.example.test/video.mp4', headers, extensionBaseUrl, sourceReferer))
      .toEqual([
        { name: 'Referer', value: 'https://video.example.test/watch/1' },
        { name: 'Origin', value: 'https://video.example.test' },
      ]);
  });

  it.each([
    ['site-supplied Referer', workerOrigin, 'https://cdn.example.test/video.mp4', [{ name: 'Referer', value: 'https://original.example.test/watch' }]],
    ['web page requests', 'https://video.example.test/watch/1', 'https://cdn.example.test/video.mp4', []],
    ['another extension', 'moz-extension://other-id/background.html', 'https://cdn.example.test/video.mp4', []],
    ['non-web requests', workerOrigin, 'moz-extension://unfoxy-id/runtime/worker.js', []],
  ])('leaves %s unchanged', (_name, originUrl, requestUrl, headers) => {
    expect(withExtractionRequestHeaders(originUrl, requestUrl, headers as WebRequestHeader[], extensionBaseUrl, sourceReferer))
      .toBeUndefined();
  });
});
