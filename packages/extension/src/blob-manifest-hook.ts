import { couldStartWithManifest, sniffManifestFormat } from '@unfoxy/parser';

const HOOK_FLAG = '__unfoxyBlobHookInstalled';
const MAX_BLOB_MANIFEST_BYTES = 2 * 1024 * 1024;

function isPlausibleManifestBlob(obj: unknown): obj is Blob {
  if (typeof Blob === 'undefined' || !(obj instanceof Blob)) {
    return false;
  }
  if (obj.size <= 0 || obj.size > MAX_BLOB_MANIFEST_BYTES) {
    return false;
  }
  const type = obj.type.toLowerCase();
  return !type || /^(?:text\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml|xml|octet-stream))/.test(type);
}

(() => {
  const globalObj = window as unknown as Record<string, unknown>;
  if (globalObj[HOOK_FLAG]) {
    return;
  }
  globalObj[HOOK_FLAG] = true;

  const originalCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = function createObjectURLWrapper(obj: Blob | MediaSource): string {
    const blobUrl = originalCreateObjectURL.call(this, obj);
    if (typeof blobUrl === 'string' && blobUrl.startsWith('blob:') && isPlausibleManifestBlob(obj)) {
      void obj
        .slice(0, 256)
        .text()
        .then((head) => {
          if (!couldStartWithManifest(head)) {
            return;
          }
          return obj.text().then((fullText) => {
            if (!sniffManifestFormat(fullText)) {
              return;
            }
            window.postMessage(
              {
                __unfoxyBlobManifest: true,
                blobUrl,
                rawText: fullText,
                pageUrl: window.location.href,
              },
              window.location.origin,
            );
          });
        })
        .catch(() => {
          // Never disrupt page scripts when reading synthetic blobs asynchronously.
        });
    }
    return blobUrl;
  };
})();
