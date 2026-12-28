import { expect, it } from 'vitest';

import { deliveredBundle } from '@robota-sdk/service-kit/testing/node';

it('ships with its own modules, the kit’s, the wiki’s and the platform’s client, all from source', async () => {
  const { modules, nodeBuiltins } = await deliveredBundle(
    new URL('../../../../wrangler.jsonc', import.meta.url),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('packages/knowledge-wiki/src/wiki-sync.ts');
  expect(modules).toContain('packages/agent-platform/src/client/client.ts');
  const own = [
    /^(?:apps\/assistant|packages\/(?:service-kit|knowledge-wiki))\/src\//u,
    /^packages\/agent-platform\/src\/(?:caller|client|contracts|kernel)\//u,
    /^packages\/agent-platform-robota\/src\/contract\//u,
    /^packages\/agent-platform-robota\/src\/(?:lookup|lookup-router|page-address)\.ts$/u,
  ];
  expect(modules.filter((file) => !own.some((one) => one.test(file)))).toEqual([]);
});
