import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pauseAfter, sleep } from '../waiting.js';

describe('waiting before another try', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('doubles with every failure up to the longest, and never asks at the same moment as everybody', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(1);
    expect([1, 2, 3, 6, 99].map((failures) => pauseAfter(failures))).toEqual([
      1_000, 2_000, 4_000, 30_000, 30_000,
    ]);
    expect(pauseAfter(9, 10_000)).toBe(10_000);
    random.mockReturnValue(0);
    expect([1, 3].map((failures) => pauseAfter(failures))).toEqual([1_000, 2_800]);
  });

  it('ends with the time, or at once when there is nothing to wait for any more', async () => {
    const ends = vi.fn();
    const [one, two] = [new AbortController(), new AbortController()];
    void sleep(1_000, one.signal).then(() => ends('time'));
    void sleep(60_000, two.signal).then(() => ends('cut'));
    await vi.advanceTimersByTimeAsync(999);
    expect(ends).not.toHaveBeenCalled();
    two.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(ends.mock.calls).toEqual([['cut'], ['time']]);
    await sleep(60_000, two.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
