import { expect, it } from 'vitest';

import { deliveredBundle } from '@robota-sdk/service-kit/testing/node';

it('ships only its own modules, the kit’s and the platform’s client from source, and nothing of Node', async () => {
  const { modules, nodeBuiltins } = await deliveredBundle(
    new URL('../../../wrangler.jsonc', import.meta.url),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('apps/agent-desk/src/server/worker.ts');
  expect(modules).toContain('packages/agent-platform/src/client/client.ts');
  const own = [
    /^(?:apps\/agent-desk|packages\/service-kit)\/src\//u,
    /^packages\/agent-platform\/src\/(?:client|contracts|kernel)\//u,
    /^packages\/agent-platform-robota\/src\/contract\//u,
  ];
  expect(modules.filter((file) => !own.some((one) => one.test(file)))).toEqual([]);
});
