import { afterEach, beforeEach, vi } from 'vitest';

/**
 * Holds every limit the product times in the test's own process: called in a suite, it stops the
 * clock of each of its tests, so what a started process answers, or its exit, ends the product's wait
 * for it, however slow the machine is. A test that wants a limit to pass advances the clock.
 */
export function holdProductTimers(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
