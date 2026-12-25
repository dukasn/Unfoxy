import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtractedFile } from '@unfoxy/extractor';
import { createBlobDownloadResource, createDownloadResource } from './download-resource.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('createDownloadResource', () => {
  it('stages completed bytes in OPFS and removes the temporary file when released', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const file: ExtractedFile = { name: 'fixture.mp4', mimeType: 'video/mp4', bytes };
    const stagedFile = new Blob([bytes], { type: file.mimeType });
    const writable = {
      write: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      abort: vi.fn(async () => undefined),
    };
    const handle = {
      createWritable: vi.fn(async () => writable),
      getFile: vi.fn(async () => stagedFile),
    };
    const root = {
      getFileHandle: vi.fn(async () => handle),
      removeEntry: vi.fn(async () => undefined),
    };
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn(async () => root) } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unfoxy-staged-file');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const resource = await createDownloadResource(file);

    expect(resource.url).toBe('blob:unfoxy-staged-file');
    expect(writable.write).toHaveBeenCalledWith(bytes);
    expect(writable.close).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).toHaveBeenCalledWith(stagedFile);
    resource.release();
    resource.release();
    expect(revoke).toHaveBeenCalledOnce();
    expect(root.removeEntry).toHaveBeenCalledWith(expect.stringMatching(/^unfoxy-.+\.download$/));
  });

  it('falls back to a typed Blob when OPFS is unavailable', async () => {
    const file: ExtractedFile = {
      name: 'fixture.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([4, 5, 6]),
    };
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn(async () => { throw new Error('unavailable'); }) } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unfoxy-fallback');

    const resource = await createDownloadResource(file);

    expect(resource.url).toBe('blob:unfoxy-fallback');
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'audio/mpeg', size: 3 }));
  });

  it('stages muxer output Blobs directly in OPFS without converting them to another byte buffer', async () => {
    const blob = new Blob([new Uint8Array([7, 8, 9])], { type: 'video/mp4' });
    const stagedFile = new Blob([new Uint8Array([7, 8, 9])], { type: blob.type });
    const writable = {
      write: vi.fn(async (_chunk: Uint8Array) => undefined),
      close: vi.fn(async () => undefined),
      abort: vi.fn(async () => undefined),
    };
    const handle = {
      createWritable: vi.fn(async () => writable),
      getFile: vi.fn(async () => stagedFile),
    };
    const root = {
      getFileHandle: vi.fn(async () => handle),
      removeEntry: vi.fn(async () => undefined),
    };
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn(async () => root) } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unfoxy-muxed-file');

    const resource = await createBlobDownloadResource(blob);

    expect(writable.write).toHaveBeenCalledOnce();
    expect(writable.write.mock.calls.flatMap(([chunk]) => Array.from(chunk))).toEqual([7, 8, 9]);
    expect(URL.createObjectURL).toHaveBeenCalledWith(stagedFile);
    resource.release();
    expect(root.removeEntry).toHaveBeenCalledOnce();
  });
});
