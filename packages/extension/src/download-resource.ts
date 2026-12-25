import type { ExtractedFile } from '@unfoxy/extractor';

export interface DownloadResource {
  url: string;
  release(): void;
}

/** Stage completed extractor bytes in OPFS so Downloads can read a file-backed Blob. */
export async function createDownloadResource(file: ExtractedFile): Promise<DownloadResource> {
  const bytes = file.bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength)
    : new Uint8Array(file.bytes);
  return createStagedDownloadResource(() => new Blob([file.bytes as BlobPart], { type: file.mimeType }), async (writable) => {
    await writable.write(bytes);
  });
}

/** Stage a muxed Blob in OPFS so Firefox Downloads can consume a file-backed URL. */
export async function createBlobDownloadResource(blob: Blob): Promise<DownloadResource> {
  return createStagedDownloadResource(() => blob, async (writable) => {
    const reader = blob.stream().getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writable.write(value);
      }
    } finally {
      reader.releaseLock();
    }
  });
}

async function createStagedDownloadResource(
  getFallbackBlob: () => Blob,
  writeContents: (writable: FileSystemWritableFileStream) => Promise<void>,
): Promise<DownloadResource> {
  const storage = navigator.storage as StorageManager & {
    getDirectory?: () => Promise<FileSystemDirectoryHandle>;
  };
  if (typeof storage?.getDirectory === 'function') {
    let root: FileSystemDirectoryHandle | undefined;
    let temporaryName: string | undefined;
    try {
      root = await storage.getDirectory();
      temporaryName = `unfoxy-${crypto.randomUUID()}.download`;
      const handle = await root.getFileHandle(temporaryName, { create: true });
      const writable = await handle.createWritable();
      try {
        await writeContents(writable);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }

      const url = URL.createObjectURL(await handle.getFile());
      return resource(url, () => {
        void root!.removeEntry(temporaryName!).catch(() => {});
      });
    } catch {
      if (root && temporaryName) void root.removeEntry(temporaryName).catch(() => {});
      // OPFS can be unavailable in private mode or out of quota; keep the
      // existing download path usable when the browser cannot stage a file.
    }
  }

  return resource(URL.createObjectURL(getFallbackBlob()));
}

function resource(url: string, cleanup?: () => void): DownloadResource {
  let released = false;
  return {
    url,
    release() {
      if (released) return;
      released = true;
      URL.revokeObjectURL(url);
      cleanup?.();
    },
  };
}

/** Keep source URLs alive until Firefox finishes reading them, including long downloads. */
export function releaseDownloadResourceWhenComplete(
  downloadId: number,
  downloadResource: DownloadResource,
): void {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    browser.downloads.onChanged.removeListener(onChanged);
    downloadResource.release();
  };
  const onChanged: Parameters<typeof browser.downloads.onChanged.addListener>[0] = (delta) => {
    if (delta.id === downloadId
      && (delta.state?.current === 'complete' || delta.state?.current === 'interrupted')) {
      release();
    }
  };
  browser.downloads.onChanged.addListener(onChanged);
  void browser.downloads.search({ id: downloadId }).then(([download]) => {
    if (download?.state === 'complete' || download?.state === 'interrupted') release();
  }).catch(() => {
    // The change listener remains responsible for cleanup if lookup fails.
  });
}
