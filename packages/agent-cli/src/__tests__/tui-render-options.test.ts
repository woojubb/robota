/**
 * The options the terminal UI is mounted with: the product's model alias map, so short model names
 * in agent definitions and fork skills resolve there as on the other surfaces, and every provider
 * definition as composed, so a profile the session cannot take is refused by capability.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedManagedProvider, createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import {
  createDefaultTuiCliAdapter,
  createNodeKeybindingsSource,
} from '@robota-sdk/agent-ui-terminal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startCliCore } from '../cli-core.js';
import { PRODUCT_MODEL_ALIASES } from '../product/model-aliases.js';
import { createThemeSurface } from '../startup/theme-surface.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { createTrustedWorkspaceProjectAccess } from './helpers/trusted-workspace-project-access.js';

import type { TProviderDefinition } from '@robota-sdk/agent-core';

process.setMaxListeners(process.getMaxListeners() + 10);

const testHost = createTestFrameworkHost();
const ORIGINAL_ARGV = process.argv;
const ORIGINAL_HOME = process.env.HOME;

describe('the terminal UI render options', () => {
  let base: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-tui-options-')));
    mkdirSync(join(base, 'project', '.test-product'), { recursive: true });
    mkdirSync(join(base, 'home'), { recursive: true });
    writeFileSync(
      join(base, 'project', '.test-product', 'settings.json'),
      JSON.stringify({
        currentProvider: 'scripted',
        providers: { scripted: { type: 'scripted', model: 'scripted-model' } },
      }),
      'utf8',
    );
    process.env.HOME = join(base, 'home');
    process.argv = ['node', 'test-product'];
    vi.spyOn(process, 'cwd').mockReturnValue(join(base, 'project'));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${String(code ?? 0)}`);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.argv = ORIGINAL_ARGV;
    process.env.HOME = ORIGINAL_HOME;
    rmSync(base, { recursive: true, force: true });
  });

  it('carry the product alias map and every definition, a managed-run one included', async () => {
    const scripted = createScriptedProvider([{ text: 'unused' }]);
    const definitions: TProviderDefinition[] = [
      {
        type: 'scripted',
        defaults: { model: 'scripted-model' },
        requiresApiKey: false,
        createProvider: () => scripted.provider,
      },
      {
        type: 'vendor-managed',
        executionKind: 'managed-run',
        createProvider: () => createScriptedManagedProvider([{ reply: 'done' }]).provider,
      },
    ];
    const mounted: Record<string, unknown>[] = [];
    const presentation = {
      createThemeSurface,
      createNodeKeybindingsSource,
      createDefaultTuiCliAdapter,
      renderApp: vi.fn((options: Record<string, unknown>) => {
        mounted.push(options);
        return Promise.resolve();
      }),
      renderSupervisedSessionView: vi.fn(),
      renderAttachedApp: vi.fn(),
      installTuiProcessGuards: vi.fn(),
      setLiveChannel: vi.fn(),
    };
    const productRuntime = createTestProductRuntime('test-product', { HOME: join(base, 'home') });

    await expect(
      startCliCore(
        {
          productRuntime,
          providerDefinitions: definitions,
          projectAccess: await createTrustedWorkspaceProjectAccess(
            join(base, 'project'),
            productRuntime,
          ),
        },
        testHost,
        () => [],
        presentation as never,
      ),
    ).rejects.toThrow('process.exit:0');

    expect(presentation.renderApp).toHaveBeenCalledTimes(1);
    const options = mounted[0]!;
    expect(options['modelAliases']).toBe(PRODUCT_MODEL_ALIASES);
    expect(options['providerDefinitions']).toEqual(definitions);
  });
});
