import { describe, expect, it } from 'vitest';

import { ConfigurationError } from './errors.js';
import { LONGEST_TIMER_MS, requireTimerLimit } from './timer-limit.js';

describe('requireTimerLimit', () => {
  it.each([1, 750, 2_147_483_647])('gives %d back unchanged', (ms) => {
    expect(requireTimerLimit('searchLimitMs', ms)).toBe(ms);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, 2_147_483_648])(
    'refuses %d, naming the option and the value',
    (ms) => {
      const check = (): number => requireTimerLimit('searchLimitMs', ms);
      expect(check).toThrow(ConfigurationError);
      expect(check).toThrow(
        `searchLimitMs must be a whole number of milliseconds from 1 to 2147483647; received ${ms}`,
      );
    },
  );

  it('takes the longest delay a timer holds', () => {
    expect(LONGEST_TIMER_MS).toBe(2_147_483_647);
  });
});
