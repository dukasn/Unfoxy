import { describe, expect, it, vi } from 'vitest';
import { createEngineRegistry } from './registry.js';
import type { ExtractionEngine } from './types.js';

function engine(
  id: string,
  supports: ExtractionEngine['supports'],
  availability: ExtractionEngine['availability'] = 'available',
): ExtractionEngine {
  return {
    id,
    availability,
    supports,
    extract: vi.fn(),
    download: vi.fn(),
    terminate: vi.fn(),
  };
}

describe('createEngineRegistry', () => {
  it('resolves the first available engine that supports the page', async () => {
    const unavailable = engine('offline', vi.fn(async () => ({
      providerId: 'offline', label: 'Offline', outputs: ['mp4' as const],
      requiresAuthentication: false, availability: 'available' as const,
    })), 'unavailable');
    const unrelated = engine('unrelated', vi.fn(async () => undefined));
    const matching = engine('matching', vi.fn(async () => ({
      providerId: 'matching', label: 'Matching', outputs: ['mp4' as const],
      requiresAuthentication: false, availability: 'available' as const,
    })));
    const registry = createEngineRegistry([unavailable, unrelated, matching]);

    await expect(registry.resolve('https://example.com/watch')).resolves.toBe(matching);
    expect(unavailable.supports).not.toHaveBeenCalled();
    expect(unrelated.supports).toHaveBeenCalledOnce();
    expect(matching.supports).toHaveBeenCalledOnce();
  });

  it('returns no engine when none support the page', async () => {
    const registry = createEngineRegistry([engine('none', vi.fn(async () => undefined))]);
    await expect(registry.resolve('https://example.com/watch')).resolves.toBeUndefined();
  });
});
