import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from './promise-timeout.js';

describe('withTimeout', () => {
  afterEach(() => vi.useRealTimers());

  it('returns a result before the deadline', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 100, 'timed out')).resolves.toBe('ok');
  });

  it('rejects a request that does not settle before the deadline', async () => {
    vi.useFakeTimers();
    const pending = withTimeout(new Promise<never>(() => {}), 25, 'request stalled');
    const assertion = expect(pending).rejects.toThrow('request stalled');
    await vi.advanceTimersByTimeAsync(25);
    await assertion;
  });
});
