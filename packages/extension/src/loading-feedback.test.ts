import { describe, expect, it, vi } from 'vitest';
import { startMessageRotation } from './loading-feedback.js';

describe('startMessageRotation', () => {
  it('rotates concise messages on one owned timer and disposes it', () => {
    const scheduled: Array<() => void> = [];
    const cancel = vi.fn();
    const changed: string[] = [];
    const dispose = startMessageRotation(['Unfoxing…', 'Ready soon…'], (message) => changed.push(message),
      (callback, delay) => { expect(delay).toBe(900); scheduled.push(callback); return 17; }, cancel, 900);
    scheduled[0]!();
    expect(changed).toEqual(['Ready soon…']);
    dispose();
    expect(cancel).toHaveBeenCalledWith(17);
  });
});
