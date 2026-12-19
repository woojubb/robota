import { deliveredBundle } from '@robota-sdk/service-kit/testing/node';
import { expect, it } from 'vitest';

it('the Worker holds nothing of Node and nothing of the tests', async () => {
  const { modules, nodeBuiltins } = await deliveredBundle(
    new URL('../../../wrangler.jsonc', import.meta.url),
  );
  expect(nodeBuiltins).toEqual([]);
  expect(modules).toContain('apps/assistant/src/server/directory/object.ts');
  expect(modules.filter((file) => /__tests__|\/testing\/|node_modules/u.test(file))).toEqual([]);
});
