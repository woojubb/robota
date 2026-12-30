import { expect, it } from 'vitest';

import { checkSearchRuntime } from '../../../../scripts/search-runtime.mjs';

it('runs Desk search and authorized browser submissions in Workers without following redirects', () => {
  expect(checkSearchRuntime()).toContain('native fetch passed');
});
