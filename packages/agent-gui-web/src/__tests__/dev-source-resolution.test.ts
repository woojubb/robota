import { productEnvironment } from '../../../product-config/src/__tests__/product-environment.js';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const installedUi = realpathSync(path.join(packageRoot, 'node_modules/@robota-sdk/agent-ui-web'));
const workspaceUi = path.resolve(packageRoot, '../agent-ui-web/src');

describe.each([
  { mode: 'development', expected: installedUi },
  { mode: 'workspace-sdk', expected: workspaceUi },
])('the GUI with workspace SDK mode $mode', ({ mode, expected }) => {
  let server: Awaited<ReturnType<typeof createServer>>;

  beforeAll(async () => {
    for (const [key, value] of Object.entries(productEnvironment('cedar'))) vi.stubEnv(key, value);
    server = await createServer({
      root: packageRoot,
      configFile: path.join(packageRoot, 'vite.config.ts'),
      mode,
      server: { middlewareMode: true, hmr: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      logLevel: 'silent',
    });
  });

  afterAll(async () => {
    await server?.close();
    vi.unstubAllEnvs();
  });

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
