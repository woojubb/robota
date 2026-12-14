import { describe, expect, it } from 'vitest';

import { MANAGED_PROVIDER_CONFORMANCE } from '../managed-provider-conformance.js';

describe.each(MANAGED_PROVIDER_CONFORMANCE)('managed provider conformance: $name', (obligation) => {
  it('holds for the scripted provider', async () => {
    await obligation.run();
  });

  it('fails for the scripted provider that breaks it', async () => {
    await expect(obligation.run(obligation.violation)).rejects.toBeDefined();
  });
});
