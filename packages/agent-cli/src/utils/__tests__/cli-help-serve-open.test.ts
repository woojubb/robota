import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { describe, expect, it } from 'vitest';

import { printHelp } from '../cli-help.js';

describe('printHelp — --serve --open', () => {
  it('describes the optional local view and tells the user where to find its code', () => {
    const help = printHelp(createTestProductRuntime());
    expect(help).toContain('--serve --open             Open the local browser view of test-product Agent CLI');
    expect(help).toContain('Enter the code from this terminal');
  });
});
