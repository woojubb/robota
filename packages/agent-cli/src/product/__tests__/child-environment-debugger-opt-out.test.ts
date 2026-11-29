/**
 * The developer's debugger opt-out is the one setting a supervised runtime has to inherit to honour
 * it: the child environment is otherwise a short projection of host-visible configuration.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanupTestProductRuntimes,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import { DEBUGGER_ATTACH_OPT_OUT_ENV } from '../../secure/debugger-attach.js';
import { childProductEnvironment } from '../child-environment.js';

afterEach(() => cleanupTestProductRuntimes());

describe('the child environment and the debugger opt-out', () => {
  it('carries the opt-out to the child when it is set', () => {
    const runtime = createTestProductRuntime('test-product', {
      [DEBUGGER_ATTACH_OPT_OUT_ENV]: '1',
    });

    expect(childProductEnvironment(runtime)[DEBUGGER_ATTACH_OPT_OUT_ENV]).toBe('1');
  });

  it('carries nothing when it is not set', () => {
    const runtime = createTestProductRuntime();

    expect(DEBUGGER_ATTACH_OPT_OUT_ENV in childProductEnvironment(runtime)).toBe(false);
  });
});
