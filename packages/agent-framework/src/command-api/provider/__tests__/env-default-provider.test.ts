/**
 * Env-var-only zero-config startup tests.
 *
 * When no settings profile resolves, provider resolution falls back to the first
 * provider definition whose `$ENV:` apiKey default resolves against the environment
 * and whose defaults include a model. Settings always win; no recognized key keeps
 * the typed ProviderConfigError.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ProviderConfigError,
  readProviderSettings,
  resolveEnvDefaultProvider,
} from '../provider-factory.js';
import { createTrustedProjectAccessFixture } from '../../../testing/trusted-project-state-fixture.js';
import { TEST_PROJECT_SETTINGS_PATHS } from '../../../testing/project-settings-path-fixture.js';
import { createWorkspaceProjectSettingsSources } from '../../../config/settings-source.js';
import { getWorkspaceProjectReader } from '../../../workspace-trust/index.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

function definition(partial: Partial<IProviderDefinition> & { type: string }): IProviderDefinition {
  return {
    createProvider: () => {
      throw new Error('not used in resolution tests');
    },
    ...partial,
  };
}

const ANTHROPIC = definition({
  type: 'anthropic',
  defaults: { model: 'claude-default-model', apiKey: '$ENV:ANTHROPIC_API_KEY' },
});
const OPENAI_NO_MODEL = definition({
  type: 'openai',
  defaults: { apiKey: '$ENV:OPENAI_API_KEY' },
});
const GEMINI = definition({
  type: 'gemini',
  defaults: { model: 'gemini-default-model', apiKey: '$ENV:GEMINI_API_KEY' },
});
const GEMMA_LITERAL_KEY = definition({
  type: 'gemma',
  defaults: { model: 'gemma-model', apiKey: 'lm-studio', baseURL: 'http://localhost:1234/v1' },
});
const DEEPSEEK = definition({
  type: 'deepseek',
  defaults: {
    model: 'deepseek-default-model',
    apiKey: '$ENV:DEEPSEEK_API_KEY',
    baseURL: 'https://api.deepseek.com/v1',
  },
});
const DEFINITIONS = [ANTHROPIC, OPENAI_NO_MODEL, GEMINI, GEMMA_LITERAL_KEY, DEEPSEEK];

/**
 * The settings files a TEST means when it says "this project's".
 *
 * The production default also reads `~/.agent/settings.json` and `~/.claude/settings.json`,
 * which no `cwd` isolates. A case whose premise is "no settings anywhere" was therefore true only on a
 * machine whose developer had never configured the CLI — and read that developer's real profile
 * otherwise. Stating the list makes the premise true by construction.
 */
async function projectSettingsSources(root: string) {
  const access = await createTrustedProjectAccessFixture(root);
  if (access.status !== 'trusted') throw new Error('Expected trusted project access.');
  return createWorkspaceProjectSettingsSources(
    getWorkspaceProjectReader(access.authority),
    TEST_PROJECT_SETTINGS_PATHS,
  );
}

describe('resolveEnvDefaultProvider', () => {
  it('synthesizes the anthropic config from definition defaults when its env key is set', () => {
    const config = resolveEnvDefaultProvider(DEFINITIONS, { ANTHROPIC_API_KEY: 'sk-test' });

    expect(config).toMatchObject({
      name: 'anthropic',
      model: 'claude-default-model',
      // Resolved key (profile-path parity); the env var NAME travels in sourceEnvVar.
      apiKey: 'sk-test',
      source: 'env-default',
      sourceEnvVar: 'ANTHROPIC_API_KEY',
      apiKeyEnv: 'ANTHROPIC_API_KEY',
    });
  });

  it('definition order decides when multiple synthesizable keys are set', () => {
    const config = resolveEnvDefaultProvider(DEFINITIONS, {
      GEMINI_API_KEY: 'g-key',
      ANTHROPIC_API_KEY: 'a-key',
    });

    expect(config?.name).toBe('anthropic');
  });

  it('falls through to the next synthesizable definition when the first key is unset', () => {
    const config = resolveEnvDefaultProvider(DEFINITIONS, { GEMINI_API_KEY: 'g-key' });

    expect(config?.name).toBe('gemini');
  });

  it('openai (no default model) never synthesizes even with its env var set', () => {
    const config = resolveEnvDefaultProvider(DEFINITIONS, { OPENAI_API_KEY: 'sk-openai' });

    expect(config).toBeUndefined();
  });

  it('gemma (literal non-$ENV apiKey) never synthesizes', () => {
    // gemma's literal key default is always "present" but is not an env reference.
    const config = resolveEnvDefaultProvider([GEMMA_LITERAL_KEY], {});

    expect(config).toBeUndefined();
  });

  it('deepseek synthesizes from its complete defaults including baseURL', () => {
    const config = resolveEnvDefaultProvider(DEFINITIONS, { DEEPSEEK_API_KEY: 'dk' });

    expect(config).toMatchObject({
      name: 'deepseek',
      model: 'deepseek-default-model',
      baseURL: 'https://api.deepseek.com/v1',
      source: 'env-default',
    });
  });

  it('empty env value does not count as set', () => {
    const config = resolveEnvDefaultProvider(DEFINITIONS, { ANTHROPIC_API_KEY: '' });

    expect(config).toBeUndefined();
  });
});

describe('readProviderSettings env-default integration', () => {
  let cwd: string | undefined;

  afterEach(() => {
    if (cwd) rmSync(cwd, { recursive: true, force: true });
    cwd = undefined;
  });

  it('no settings anywhere + env key set → env-default config', () => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-env-default-')));

    const config = readProviderSettings([], {
      providerDefinitions: DEFINITIONS,
      env: { ANTHROPIC_API_KEY: 'sk-test' },
      // The default list reaches the developer's real `~/.agent/settings.json`, which
      // no `cwd` isolates — "no settings anywhere" has to be stated, not hoped for.
    });

    expect(config.name).toBe('anthropic');
    expect(config.source).toBe('env-default');
  });

  it('settings profile wins over the env key', async () => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-env-default-')));
    const agentDir = join(cwd, '.agent');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'settings.json'),
      JSON.stringify({
        currentProvider: 'gemini',
        providers: {
          gemini: { type: 'gemini', model: 'configured-model', apiKey: '$ENV:GEMINI_API_KEY' },
        },
      }),
      'utf8',
    );

    const config = readProviderSettings(await projectSettingsSources(cwd), {
      providerDefinitions: DEFINITIONS,
      env: { ANTHROPIC_API_KEY: 'sk-test', GEMINI_API_KEY: 'g-key' },
    });

    expect(config.name).toBe('gemini');
    expect(config.model).toBe('configured-model');
    expect(config.source).toBeUndefined();
  });

  it('no profile + no recognized env key → ProviderConfigError unchanged', () => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-env-default-')));

    expect(() =>
      readProviderSettings([], {
        providerDefinitions: DEFINITIONS,
        env: {},
      }),
    ).toThrow(ProviderConfigError);
  });
});

describe('incompatible default credentials', () => {
  const message = 'Choose a compatible API key.';
  it.each([
    { variable: 'SESSION_TOKEN', reads: [] },
    { variable: 'CUSTOM_KEY', reads: ['CUSTOM_KEY'] },
  ])('rejects $variable without selecting another account', ({ variable, reads }) => {
    const selected = definition({
      type: 'test',
      defaults: { model: 'test', apiKey: '$ENV:' + variable },
      credentialRequirement: {
        anyOf: ['apiKey'],
        incompatible: { environmentNames: ['SESSION_TOKEN'], prefixes: ['session-'], message },
      },
    });
    const calls: string[] = [];
    expect(() =>
      resolveEnvDefaultProvider([selected, GEMINI], (name) => {
        calls.push(name);
        return name === variable ? 'session-private' : 'ordinary-key';
      }),
    ).toThrow(new ProviderConfigError(message));
    expect(calls).toEqual(reads);
  });
});
