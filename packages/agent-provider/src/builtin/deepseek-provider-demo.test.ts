import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { nodeOnSource } from '../__tests__/node-on-source';

const example = new URL('../../examples/deepseek-provider-demo.mjs', import.meta.url);

it('verifies real offline definitions/composition and reports a catalog mismatch as failure', async () => {
  const success = await nodeOnSource([fileURLToPath(example)]);
  expect(success.status, success.stderr || success.stdout).toBe(0);
  expect(success.stdout.match(/YES ✓/g)).toHaveLength(14);
  expect(success.stdout).toContain(
    'PASS — DeepSeek definition and built-in default composition verified offline.',
  );
  expect(success.stdout).not.toContain('CLI integration');

  // Only the child's in-memory catalog changes. No provider instance, keys, files or network.
  const failure = await nodeOnSource([
    '--input-type=module',
    '-e',
    `
    import { createDeepSeekProviderDefinition } from '@robota-sdk/agent-provider/deepseek';
    const catalog = createDeepSeekProviderDefinition().modelCatalog;
    const entry = catalog.find((value) => value.id === 'deepseek-flash');
    entry.lifecycle = 'deprecated';
    await import(${JSON.stringify(example.href)});
  `,
  ]);
  expect(failure.status, failure.stderr || failure.stdout).toBe(1);
  expect(failure.stdout).toContain('model catalog has active deepseek-flash: NO ✗');
  expect(failure.stdout).toContain('FAIL — one or more scenarios did not pass.');
});
