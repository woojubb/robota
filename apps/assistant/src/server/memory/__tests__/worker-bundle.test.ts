import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { workerBundle } from '@robota-sdk/service-kit/testing/node';

it('ships with its own modules, the kit’s and the wiki’s, and nothing of Node or an SDK', async () => {
  const { modules, nodeBuiltins } = await workerBundle(
    fileURLToPath(new URL('../../worker.ts', import.meta.url)),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('packages/knowledge-wiki/src/wiki-sync.ts');
  const own = /^(?:apps\/assistant|packages\/(?:service-kit|knowledge-wiki))\/src\//u;
  expect(modules.filter((file) => !own.test(file))).toEqual([]);
});
