import { describe, expect, it, vi } from 'vitest';

import { createLiveDeliveryQueue } from '../live-delivery.js';

describe('live telemetry delivery', () => {
  it('serializes a reentrant enqueue and drains both accepted writes on concurrent shutdown', async () => {
    const sent: number[] = [];
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closing: Promise<void> | undefined;
    const queue = createLiveDeliveryQueue(
      'console',
      async (value: number) => {
        sent.push(value);
        if (value === 1) {
          queue.enqueue(2);
          closing = queue.shutdown();
          await blocked;
        }
      },
      vi.fn(),
    );

    queue.enqueue(1);
    expect(sent).toEqual([1]);
    expect(() => queue.enqueue(3)).toThrow(/queue/u);
    const again = queue.shutdown();
    release?.();
    await Promise.all([closing, again]);
    expect(sent).toEqual([1, 2]);
  });

  it('drops only stale work on failure and accepts fresh work even if diagnostics reject', async () => {
    const sent: number[] = [];
    const report = vi.fn(async () => {
      queue.enqueue(3);
      throw new Error('diagnostic failed');
    });
    const queue = createLiveDeliveryQueue(
      'metric',
      async (value: number) => {
        sent.push(value);
        if (value === 1) throw new Error('collector unavailable');
      },
      report,
    );

    queue.enqueue(1);
    queue.enqueue(2);
    await Promise.resolve();
    await queue.shutdown();
    expect(sent).toEqual([1, 3]);
    expect(report).toHaveBeenCalledOnce();
  });
});
