import { sniffManifestFormat } from '@unfoxy/parser';
import type { ExtensionMessage } from '@unfoxy/shared';

interface BlobManifestPayload {
  __unfoxyBlobManifest?: unknown;
  blobUrl?: unknown;
  rawText?: unknown;
  pageUrl?: unknown;
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) {
    return;
  }
  const data = event.data as BlobManifestPayload | null | undefined;
  if (!data || data.__unfoxyBlobManifest !== true) {
    return;
  }
  if (typeof data.blobUrl !== 'string' || !data.blobUrl.startsWith('blob:')) {
    return;
  }
  if (typeof data.rawText !== 'string' || !sniffManifestFormat(data.rawText)) {
    return;
  }
  const message: ExtensionMessage = {
    type: 'REGISTER_BLOB_MANIFEST',
    blobUrl: data.blobUrl,
    rawText: data.rawText,
    pageUrl: typeof data.pageUrl === 'string' ? data.pageUrl : window.location.href,
  };
  void browser.runtime.sendMessage(message).catch(() => {
    // Background may ignore updates if the tab navigated away.
  });
});
