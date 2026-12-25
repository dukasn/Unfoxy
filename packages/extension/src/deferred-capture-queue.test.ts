import { describe, expect, it } from 'vitest';
import { DeferredCaptureQueue } from './deferred-capture-queue.js';

describe('DeferredCaptureQueue', () => {
  it('prevents direct items from evicting buffered manifests and drains manifests first', () => {
    const queue = new DeferredCaptureQueue({ maxManifestsPerTab: 5, maxDirectPerTab: 2 });
    const order: string[] = [];

    expect(queue.enqueue(1, 'manifest', 'm1', () => order.push('m1'))).toBe(true);
    expect(queue.enqueue(1, 'direct', 'd1', () => order.push('d1'))).toBe(true);
    expect(queue.enqueue(1, 'direct', 'd2', () => order.push('d2'))).toBe(true);
    expect(queue.enqueue(1, 'direct', 'd3', () => order.push('d3'))).toBe(true);

    expect(queue.stats(1)).toEqual({
      manifests: 1,
      direct: 2,
      enabled: false,
      sawFragments: false,
    });

    for (const run of queue.enable(1)) run();
    expect(order).toEqual(['m1', 'd2', 'd3']);
    expect(queue.enqueue(1, 'direct', 'd4', () => order.push('d4'))).toBe(false);
  });

  it('tracks fragment sighting independently of buffered tasks and resets on clearTab', () => {
    const queue = new DeferredCaptureQueue();
    queue.markFragmentSeen(4);
    expect(queue.hasSeenFragments(4)).toBe(true);
    queue.clearTab(4);
    expect(queue.hasSeenFragments(4)).toBe(false);
  });
});
