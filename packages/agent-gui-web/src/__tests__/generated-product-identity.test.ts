import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { embeddedProductIdentity, publicProductConfig } from '@robota-sdk/product-config';
import { loadProductConfig } from '@robota-sdk/product-config/node';
import { loadConfigFromFile } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { productEnvironment } from '../../../product-config/src/__tests__/product-environment.js';

const checkout = fileURLToPath(new URL('../../../../', import.meta.url));
const generated = loadProductConfig({ environment: productEnvironment('cedar') });

/** The configuration `vite build` reads from this page's own config file, loaded the way Vite does. */
async function builtProduct(workspace: string): Promise<{ identity: { displayName: string } }> {
  const page = join(workspace, 'packages/agent-gui-web');
  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(page, 'vite.config.ts'),
    page,
    'silent',
  );
  return JSON.parse(String(loaded?.config.define?.['__PRODUCT_PUBLIC_CONFIG__']));
}

describe('the product a GUI page is built for', () => {
  let workspace: string;

  /** A generated workspace: the build's sources, with dependencies installed somewhere else. */
  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'agent-test-gui-workspace-'));
    for (const file of [
      'packages/agent-gui-web/vite.config.ts',
      'packages/agent-gui-web/package.json',
      'products/robota.mjs',
      'scripts/dev/workspace-sdk-manifests.mjs',
      'scripts/harness/workspace-packages.mjs',
    ])
      cpSync(join(checkout, file), join(workspace, file));
    symlinkSync(
      join(checkout, 'packages/agent-gui-web/node_modules'),
      join(workspace, 'packages/agent-gui-web/node_modules'),
      'junction',
    );
    mkdirSync(join(workspace, '.product'));
  });

  afterEach(() => rmSync(workspace, { recursive: true, force: true }));

  function write(name: string, value: unknown): void {
    writeFileSync(join(workspace, '.product', name), JSON.stringify(value));
  }

  it('is the one its workspace was generated for, wherever its dependencies are installed', async () => {
    write('public-config.json', publicProductConfig(generated));
    write('identity.json', embeddedProductIdentity(generated));

    expect((await builtProduct(workspace)).identity.displayName).toBe('cedar Agent');
  });

  it('is refused when only half of the generated product is there', async () => {
    write('public-config.json', publicProductConfig(generated));

    await expect(builtProduct(workspace)).rejects.toThrow('must be present together');
  });
});
