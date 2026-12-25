import type { ByteRange, MediaSegment } from '@unfoxy/shared';

export interface FetchSegmentsWithRefreshOptions {
  segments: readonly MediaSegment[];
  tabId: number;
  fetchBytes: (
    url: string,
    tabId: number,
    range?: ByteRange,
    signal?: AbortSignal,
  ) => Promise<Uint8Array>;
  refreshPlaylist: () => Promise<readonly MediaSegment[] | null>;
  onSegment: (bytes: number) => void;
  signal?: AbortSignal;
}

/** Returns `true` when an HTTP error reflects expired or rejected CDN auth tokens. */
export function isExpiredTokenHttpError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\((?:401|403|410)\)/.test(message);
}

/**
 * Fetches ordered segments, refreshing the media playlist once on expired-token
 * (`401`/`403`/`410`) errors so long downloads with short-lived URL signatures
 * can resume transparently.
 */
export async function* fetchSegmentsWithTokenRefresh(
  options: FetchSegmentsWithRefreshOptions,
): AsyncGenerator<Uint8Array> {
  let activeSegments = options.segments;
  let refreshed = false;

  for (let index = 0; index < activeSegments.length; index++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const segment = activeSegments[index]!;
    try {
      const bytes = await options.fetchBytes(
        segment.url,
        options.tabId,
        segment.byteRange,
        options.signal,
      );
      options.onSegment(bytes.byteLength);
      yield bytes;
    } catch (error) {
      if (refreshed || options.signal?.aborted || !isExpiredTokenHttpError(error)) {
        throw error;
      }
      const nextSegments = await options.refreshPlaylist();
      const refreshedSegment = nextSegments?.[index];
      if (!nextSegments || !refreshedSegment) {
        throw error;
      }
      activeSegments = nextSegments;
      refreshed = true;
      const bytes = await options.fetchBytes(
        refreshedSegment.url,
        options.tabId,
        refreshedSegment.byteRange,
        options.signal,
      );
      options.onSegment(bytes.byteLength);
      yield bytes;
    }
  }
}
