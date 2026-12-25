import { expect, it } from 'vitest';
import { organizationScheduler } from '../scheduler.js';
import { fixture } from './fixtures.js';
import { manualScheduler } from './manual-scheduler.js';

it('schedules and cancels on Node timers unless the composition gives a scheduler', async () => {
  const scheduler = organizationScheduler();
  const ran: string[] = [];
  const cancel = scheduler.schedule(() => ran.push('cancelled'), 1);
  cancel();
  // Timers of one length run in the order they were set, so the cancelled one would have run first.
  await new Promise<void>((resolve) => {
    scheduler.schedule(() => {
      ran.push('kept');
      resolve();
    }, 1);
  });
  expect(ran).toEqual(['kept']);
  const before = performance.now();
  const read = scheduler.monotonicNow();
  expect(read).toBeGreaterThanOrEqual(before);
  expect(read).toBeLessThanOrEqual(performance.now());
});

it('ends an effect at its deadline when the broker is composed without a scheduler', async () => {
  const f = fixture();
  try {
    const broker = f.broker(
      [
        {
          resource: 'asset',
          operation: 'read',
          roles: ['operator'],
          requiresApproval: false,
          reserve: () => ({ tokens: 10, timeMs: 1, costMicros: 10 }),
          execute: () => new Promise(() => {}),
        },
      ],
      { scheduler: undefined },
    );
    await expect(broker.apply(f.call(f.request()))).rejects.toThrow('outcome-unknown');
  } finally {
    f.cleanup();
  }
});

it('keeps the composed clock and timers when their object changes later', () => {
  const composed = manualScheduler();
  const scheduler = organizationScheduler(composed);
  Object.assign(composed, { monotonicNow: () => 0, schedule: () => () => {} });
  const ran: string[] = [];
  scheduler.schedule(() => ran.push('due'), 5);
  composed.advance(5);
  expect(ran).toEqual(['due']);
  expect(scheduler.monotonicNow()).toBe(5);
});
