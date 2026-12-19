import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { workerBundle } from '@robota-sdk/service-kit/testing/node';

it('brings a Worker only its own modules and the kit’s, and nothing of Node', async () => {
  const { modules, nodeBuiltins } = await workerBundle(
    fileURLToPath(new URL('./__fixtures__/worker.ts', import.meta.url)),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('packages/knowledge-wiki/src/wiki-sync.ts');
  expect(
    modules.filter((file) => !/^packages\/(?:knowledge-wiki|service-kit)\/src\//u.test(file)),
  ).toEqual([]);
});
