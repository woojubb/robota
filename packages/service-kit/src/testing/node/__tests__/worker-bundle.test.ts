import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { workerBundle } from '../index.js';

describe('what a Worker’s bundle holds', () => {
  const folder = mkdtempSync(join(tmpdir(), 'worker-bundle-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const kit = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)));

  it('names the modules with code in it, and leaves what the runtime brings outside', async () => {
    const entry = join(folder, 'worker.ts');
    writeFileSync(
      entry,
      `import { DurableObject } from 'cloudflare:workers';
       import { networkOf } from ${kit('../../../index.ts')};
       export class Data extends DurableObject {}
       export default { fetch: () => new Response(networkOf('203.0.113.9')) };`,
    );
    const { bytes, modules, nodeBuiltins } = await workerBundle(entry);
    expect(modules.filter((file) => file.startsWith('packages/'))).toEqual([
      'packages/service-kit/src/http/network.ts',
    ]);
    expect(nodeBuiltins).toEqual([]);
    expect(bytes).toBeGreaterThan(0);
  });

  it('names the Node built-ins it would need, however they are spelled', async () => {
    const entry = join(folder, 'node.ts');
    writeFileSync(
      entry,
      `import { readFileSync } from 'node:fs';
       import { join } from 'path';
       export default { fetch: () => new Response(readFileSync(join('a', 'b'))) };`,
    );
    expect((await workerBundle(entry)).nodeBuiltins.sort()).toEqual(['node:fs', 'path']);
  });

  it('refuses a Worker that takes in what is only for tests on Node', async () => {
    const entry = fileURLToPath(new URL('./__fixtures__/takes-node-tests.ts', import.meta.url));
    await expect(workerBundle(entry)).rejects.toThrow(/service-kit\/testing\/node/u);
  });
});
