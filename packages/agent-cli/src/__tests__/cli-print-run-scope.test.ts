/**
 * A print run builds a provider, a helper provider and a provider connection host, and the run ends
 * through the print mode's own exit. Every one of them must be closed there, not only the ones that
 * exit path happened to list.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';

import { startCli } from '../cli.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from './helpers/test-home.js';

import type {
  IAIProvider,
  IManagedRunProvider,
  IProviderDefinition,
  IProviderDefinitionConfig,
} from '@robota-sdk/agent-core';
import type { IOpenRouterConnectionHost } from '../startup/openrouter-connection-host.js';

const originalArgv = process.argv;
let home: string | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  process.argv = originalArgv;
  if (home !== undefined) await removeTestHome(home);
  home = undefined;
});

describe('a print run exit', () => {
  it('shuts the connection host down and closes both the provider and the helper provider', async () => {
    home = mkdtempSync(join(tmpdir(), 'test-product-print-run-scope-'));
    const closed: string[] = [];
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    await startTestHomeBroker(home, runtime);
    const settingsPath = runtime.layout.userPaths.settings;
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        currentProvider: 'main',
        helperProvider: 'helper',
        providers: {
          main: { type: 'scope-main', model: 'main-model', apiKey: 'k' },
          helper: { type: 'scope-helper', model: 'helper-model', apiKey: 'k' },
        },
      }),
    );
    const main: IManagedRunProvider = {
      ...createScriptedManagedProvider([{ reply: 'done' }], { name: 'scope-main' }).provider,
      close: async () => void closed.push('provider'),
    };
    const definitions: IProviderDefinition[] = [
      {
        type: 'scope-main',
        executionKind: 'managed-run',
        defaults: { model: 'main-model' },
        requiresApiKey: false,
        createProvider: () => main as unknown as IAIProvider,
      },
      {
        type: 'scope-helper',
        defaults: { model: 'helper-model' },
        requiresApiKey: false,
        createProvider: (config: IProviderDefinitionConfig) =>
          ({
            name: config.name,
            model: config.model,
            close: async () => void closed.push('helper'),
          }) as unknown as IAIProvider,
      },
    ];
    const connectionHost = {
      connect: vi.fn(),
      resolveCredential: async (config: IProviderDefinitionConfig) => config,
      getResolvedSecrets: () => [],
      shutdown: () => void closed.push('host'),
    } as unknown as IOpenRouterConnectionHost;

    vi.spyOn(process, 'cwd').mockReturnValue(home);
    // The real exit ends the process on the spot, so only what was closed before it counts.
    let closedAtExit: string[] = [];
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      closedAtExit = [...closed];
      throw new Error(`process.exit:${String(code ?? 0)}`);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    process.argv = ['node', 'test-product', '-p', 'hello'];

    await expect(
      startCli({
        productRuntime: runtime,
        providerDefinitions: definitions,
        providerConnectionHost: connectionHost,
      }),
    ).rejects.toThrow('process.exit:0');

    expect(closedAtExit.sort()).toEqual(['helper', 'host', 'provider']);
  });
});
