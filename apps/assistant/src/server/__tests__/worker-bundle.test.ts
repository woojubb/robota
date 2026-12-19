import { fileURLToPath } from 'node:url';

import { workerBundle } from '@robota-sdk/service-kit/testing/node';
import { expect, it } from 'vitest';

it('the Worker holds nothing of Node and nothing of the tests', async () => {
  const { modules, nodeBuiltins } = await workerBundle(
    fileURLToPath(new URL('../worker.ts', import.meta.url)),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('apps/assistant/src/server/directory/object.ts');
  expect(modules.filter((file) => /__tests__|\/testing\/|node_modules/u.test(file))).toEqual([]);
});
