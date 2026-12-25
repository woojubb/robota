import { onTestFinished, vi } from 'vitest';

/**
 * For the rest of a test only the test moves `setTimeout`. A wait that ends all the same was woken: its
 * deadline cannot have passed.
 */
export function holdTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => void vi.useRealTimers());
}
