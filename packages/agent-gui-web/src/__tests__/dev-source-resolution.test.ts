import { productEnvironment } from '../../../product-config/src/__tests__/product-environment.js';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { publicProductConfig } from '@robota-sdk/product-config';
import { loadProductConfig } from '@robota-sdk/product-config/node';
import { createServer, mergeConfig } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { guiWebConfig } from '../../vite.config.js';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const installedUi = realpathSync(path.join(packageRoot, 'node_modules/@robota-sdk/agent-ui-web'));
const workspaceUi = path.resolve(packageRoot, '../agent-ui-web/src');
const product = publicProductConfig(loadProductConfig({ environment: productEnvironment() }));

describe.each([
  { mode: 'development', expected: installedUi },
  { mode: 'workspace-sdk', expected: workspaceUi },
])('the GUI with workspace SDK mode $mode', ({ mode, expected }) => {
  let server: Awaited<ReturnType<typeof createServer>>;

  beforeAll(async () => {
    server = await createServer(
      mergeConfig(guiWebConfig(product, { command: 'serve', mode }), {
        root: packageRoot,
        configFile: false,
        mode,
        server: { middlewareMode: true, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true, include: [] },
        logLevel: 'silent',
      }),
    );
  });

  afterAll(() => server?.close());

  it.each(['client', 'styles/theme.css'])('resolves the UI library %s export', async (subpath) => {
    const resolved = await server.pluginContainer.resolveId(
      `@robota-sdk/agent-ui-web/${subpath}`,
      path.join(packageRoot, 'src', subpath === 'client' ? 'main.tsx' : 'main.css'),
    );

    expect(resolved).toBeDefined();
    expect(realpathSync(resolved!.id.split('?')[0]!).startsWith(`${expected}${path.sep}`)).toBe(
      true,
    );
  });
});
