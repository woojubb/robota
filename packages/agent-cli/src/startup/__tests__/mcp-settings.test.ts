import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
/**
 * `resolveMcpSettings` reads `mcp.autoBackgroundMs` / `mcp.callTimeoutMs` from the
 * SAME layered settings documents `resolveMcpDefinitions` reads `mcpServers` from, folding per key by
 * the same precedence order — never through `agent-framework`'s `SettingsSchema`.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  WorkspaceTrustService,
  createWorkspaceProjectSettingsSources,
  getWorkspaceProjectReader,
} from '@robota-sdk/agent-framework';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_MCP_AUTO_BACKGROUND_MS,
  DEFAULT_MCP_CALL_TIMEOUT_MS,
  resolveMcpSettings,
} from '../mcp-settings.js';
import { productProjectSettings } from '../../product/project-settings.js';
import { createProductUserSettingsSources } from '../../product/user-settings.js';

import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import type { IWorkspaceIdentity, TSettingsSource } from '@robota-sdk/agent-framework';
const PRODUCT_PROJECT_SETTINGS = productProjectSettings(createTestProductRuntime());


const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = makeCanonicalTempDir(prefix);
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A trusted project's settings sources, minted through the real trust-service path (no forged reader). */
async function trustedProjectSettingsSources(root: string): Promise<readonly TSettingsSource[]> {
  const identity: IWorkspaceIdentity = {
    repositoryKey: `fixture:${root}`,
    displayPath: root,
    worktreeRoot: root,
  };
  const service = new WorkspaceTrustService({
    projectFiles: createNodeWorkspaceProjectFiles(),
    identityResolver: { resolve: () => identity },
    store: {
      inspect: async () => ({ state: 'trusted', generation: 1 }),
      grant: async () => ({ state: 'trusted', generation: 1 }),
      revoke: async () => ({ state: 'revoked', generation: 2 }),
    },
  });
  const access = await service.inspect(root);
  if (access.status !== 'trusted') throw new Error('Fixture trust service did not return trusted.');
  return createWorkspaceProjectSettingsSources(
    getWorkspaceProjectReader(access.authority),
    PRODUCT_PROJECT_SETTINGS,
  );
}

/** The settings of a person whose only settings file declares this `mcp` object. */
function resolveUserSettings(mcp: Readonly<Record<string, number>>) {
  const userHome = tempRoot('test-product-mcp-settings-range-');
  mkdirSync(join(userHome, '.test-product'), { recursive: true });
  writeFileSync(join(userHome, '.test-product', 'settings.json'), JSON.stringify({ mcp }));
  return resolveMcpSettings(
    createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })),
  );
}

describe('resolveMcpSettings', () => {
  it('defaults to 120000 / 600000 with handoff enabled when no layer declares mcp', () => {
    const userHome = tempRoot('test-product-mcp-settings-empty-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(join(userHome, '.test-product', 'settings.json'), JSON.stringify({ language: 'en' }));

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.autoBackgroundMs).toBe(DEFAULT_MCP_AUTO_BACKGROUND_MS);
    expect(resolution.callTimeoutMs).toBe(DEFAULT_MCP_CALL_TIMEOUT_MS);
    expect(resolution.handoffEnabled).toBe(true);
    expect(resolution.problems).toEqual([]);
    expect(resolution.diagnostics).toEqual([]);
  });

  it('layers per key: a higher-precedence (project) document overrides only the key it declares', async () => {
    const userHome = tempRoot('test-product-mcp-settings-user-');
    const projectRoot = tempRoot('test-product-mcp-settings-project-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 30_000, callTimeoutMs: 90_000 } }),
    );
    mkdirSync(join(projectRoot, '.test-product'), { recursive: true });
    writeFileSync(
      join(projectRoot, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 45_000 } }),
    );

    const settingsSources = [
      ...createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })),
      ...(await trustedProjectSettingsSources(projectRoot)),
    ];
    const resolution = resolveMcpSettings(settingsSources);

    // project beats user for the key it declares...
    expect(resolution.autoBackgroundMs).toBe(45_000);
    // ...and the user layer's value survives for the key project left undeclared.
    expect(resolution.callTimeoutMs).toBe(90_000);
    expect(resolution.handoffEnabled).toBe(true);
    expect(resolution.problems).toEqual([]);
  });

  it('0 disables the handoff silently (no diagnostic)', () => {
    const userHome = tempRoot('test-product-mcp-settings-zero-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 0 } }),
    );

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.autoBackgroundMs).toBe(0);
    expect(resolution.handoffEnabled).toBe(false);
    expect(resolution.problems).toEqual([]);
    expect(resolution.diagnostics).toEqual([]);
  });

  it('autoBackgroundMs >= callTimeoutMs disables the handoff with exactly one diagnostic', () => {
    const userHome = tempRoot('test-product-mcp-settings-ge-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 600_000, callTimeoutMs: 600_000 } }),
    );

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.handoffEnabled).toBe(false);
    expect(resolution.problems).toEqual([]);
    expect(resolution.diagnostics).toHaveLength(1);
    expect(resolution.diagnostics[0]).toContain('autoBackgroundMs');
    expect(resolution.diagnostics[0]).toContain('callTimeoutMs');
  });

  it('a negative value is a reported problem; the default is not silently used', () => {
    const userHome = tempRoot('test-product-mcp-settings-negative-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    const settingsPath = join(userHome, '.test-product', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ mcp: { autoBackgroundMs: -1 } }));

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.autoBackgroundMs).toBe(DEFAULT_MCP_AUTO_BACKGROUND_MS);
    expect(resolution.problems).toHaveLength(1);
    expect(resolution.problems[0]).toMatchObject({
      key: 'autoBackgroundMs',
      source: 'user',
      origin: settingsPath,
    });
    expect(resolution.problems[0]?.reason).toBe('"autoBackgroundMs" must be a whole number of milliseconds from 0 to 2147483647, got -1');
  });

  it.each([
    ['callTimeoutMs', 0, 1],
    ['callTimeoutMs', 2 ** 31, 1],
    ['autoBackgroundMs', 2 ** 31, 0],
  ] as const)('%s of %d is a reported problem that names the key and its range', (key, value, least) => {
    const resolution = resolveUserSettings({ [key]: value });

    expect(resolution.autoBackgroundMs).toBe(DEFAULT_MCP_AUTO_BACKGROUND_MS);
    expect(resolution.callTimeoutMs).toBe(DEFAULT_MCP_CALL_TIMEOUT_MS);
    expect(resolution.problems).toEqual([
      expect.objectContaining({
        key,
        reason: `"${key}" must be a whole number of milliseconds from ${least} to 2147483647, got ${value}`,
      }),
    ]);
  });

  it('takes the ends of both ranges', () => {
    const longest = resolveUserSettings({ autoBackgroundMs: 2 ** 31 - 2, callTimeoutMs: 2 ** 31 - 1 });
    expect(longest).toMatchObject({ handoffEnabled: true, problems: [], diagnostics: [] });
    expect(longest.callTimeoutMs).toBe(2 ** 31 - 1);

    const shortest = resolveUserSettings({ autoBackgroundMs: 0, callTimeoutMs: 1 });
    expect(shortest).toMatchObject({ autoBackgroundMs: 0, callTimeoutMs: 1, problems: [] });
  });

  it('a non-integer value is a reported problem; the default is not silently used', () => {
    const userHome = tempRoot('test-product-mcp-settings-noninteger-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { callTimeoutMs: 1234.5 } }),
    );

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.callTimeoutMs).toBe(DEFAULT_MCP_CALL_TIMEOUT_MS);
    expect(resolution.problems).toHaveLength(1);
    expect(resolution.problems[0]).toMatchObject({ key: 'callTimeoutMs', source: 'user' });
  });

  it('an invalid key refuses the WHOLE document — a valid sibling key in the same document is not applied', () => {
    const userHome = tempRoot('test-product-mcp-settings-whole-doc-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    writeFileSync(
      join(userHome, '.test-product', 'settings.json'),
      JSON.stringify({ mcp: { autoBackgroundMs: 'not-a-number', callTimeoutMs: 90_000 } }),
    );

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.autoBackgroundMs).toBe(DEFAULT_MCP_AUTO_BACKGROUND_MS);
    // The valid `callTimeoutMs: 90_000` sibling is refused along with the document, not applied.
    expect(resolution.callTimeoutMs).toBe(DEFAULT_MCP_CALL_TIMEOUT_MS);
    expect(resolution.problems).toHaveLength(1);
    expect(resolution.problems[0]).toMatchObject({ key: 'autoBackgroundMs', source: 'user' });
  });

  it('reports an invalid-json layer as a problem naming its origin, never silently', () => {
    const userHome = tempRoot('test-product-mcp-settings-invalid-json-');
    mkdirSync(join(userHome, '.test-product'), { recursive: true });
    const settingsPath = join(userHome, '.test-product', 'settings.json');
    writeFileSync(settingsPath, '{ this is not json');

    const resolution = resolveMcpSettings(createProductUserSettingsSources(createTestProductRuntime('test-product', { HOME: userHome })));

    expect(resolution.autoBackgroundMs).toBe(DEFAULT_MCP_AUTO_BACKGROUND_MS);
    expect(resolution.callTimeoutMs).toBe(DEFAULT_MCP_CALL_TIMEOUT_MS);
    expect(resolution.problems).toHaveLength(1);
    expect(resolution.problems[0]).toMatchObject({
      key: '*',
      source: 'user',
      origin: settingsPath,
    });
    expect(resolution.problems[0]?.reason).toContain('invalid JSON');
  });
});
