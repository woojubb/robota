import { expect, it } from 'vitest';

import { checkSearchRuntime } from '../../../../scripts/search-runtime.mjs';

it('executes the real Desk search in Workers and never follows a redirect', () => {
  expect(checkSearchRuntime()).toContain('native fetch passed');
});
