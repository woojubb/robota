import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { workerBundle } from '@robota-sdk/service-kit/testing/node';

it('ships only its own modules and the kit’s, and nothing of Node', async () => {
  const { modules, nodeBuiltins } = await workerBundle(
    fileURLToPath(new URL('../worker.ts', import.meta.url)),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('apps/agent-desk/src/server/worker.ts');
  expect(modules).toContain('packages/service-kit/src/platform.ts');
  expect(
    modules.filter((file) => !/^(?:apps\/agent-desk|packages\/service-kit)\/src\//u.test(file)),
  ).toEqual([]);
});
