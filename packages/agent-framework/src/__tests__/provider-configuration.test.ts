import {
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import {
  applyActiveModelChange as applyActiveModelChangeToStores,
  applyProviderConfiguration as applyProviderConfigurationToStore,
  applyProviderSwitch as applyProviderSwitchToStore,
  resolveProviderSettingsWriteTarget,
} from '../command-api/provider/provider-configuration.js';
import { readProviderSettings as readProviderSettingsFromSources } from '../command-api/provider/provider-factory.js';
import { createNodeHostSettingsSource } from '../config/node-host-settings-source.js';
import { createNodeHostSettingsStore } from '../config/node-host-settings-store.js';

import type { IActiveModelChangeOptions } from '../command-api/provider/provider-configuration.js';
import type {
  IProviderSetupInput,
  IProviderSettingsBuildOptions,
} from '../command-api/provider/provider-settings.js';
import type { IProviderSwitchOptions } from '../command-api/provider/provider-configuration.js';

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'agent-provider-configuration-test-')));
const ORIGINAL_HOME = process.env.HOME;

function nodeHostProviderSettingsPaths(cwd: string): string[] {
  const userHome = process.env.HOME ?? process.env.USERPROFILE ?? '/';
  return [
    join(userHome, '.agent', 'settings.json'),
    join(userHome, '.claude', 'settings.json'),
    join(cwd, '.agent', 'settings.json'),
    join(cwd, '.agent', 'settings.local.json'),
    join(cwd, '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.local.json'),
  ];
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function readProviderSettings(
  cwd: string,
  options: Parameters<typeof readProviderSettingsFromSources>[1] = {},
) {
  return readProviderSettingsFromSources(
    nodeHostProviderSettingsPaths(cwd).map((path) => createNodeHostSettingsSource('user', path)),
    options,
  );
}

function hostStores(paths: readonly string[]) {
  return paths.map((path) => createNodeHostSettingsStore('user', path));
}

function applyProviderConfiguration(
  path: string,
  input: IProviderSetupInput,
  options: IProviderSettingsBuildOptions = {},
) {
  return applyProviderConfigurationToStore(
    createNodeHostSettingsStore('user', path),
    input,
    options,
  );
}

function applyProviderSwitch(
  path: string,
  profileName: string,
  options: IProviderSwitchOptions = {},
) {
  return applyProviderSwitchToStore(
    createNodeHostSettingsStore('user', path),
    profileName,
    options,
  );
}

function resolveProviderSettingsWriteTargetPath(
  cwd: string,
  options: { settingsPaths?: readonly string[] } = {},
) {
  const stores = hostStores(options.settingsPaths ?? nodeHostProviderSettingsPaths(cwd));
  return resolveProviderSettingsWriteTarget(stores).displayName;
}

function applyActiveModelChange(
  cwd: string,
  modelId: string,
  options: IActiveModelChangeOptions & { settingsPaths?: readonly string[] } = {},
) {
  const stores = hostStores(options.settingsPaths ?? nodeHostProviderSettingsPaths(cwd));
  return applyActiveModelChangeToStores(
    stores.map((store) => store.source),
    stores,
    modelId,
    options.providerOverride === undefined ? {} : { providerOverride: options.providerOverride },
  );
}

describe('provider configuration writes', () => {
  beforeEach(() => {
    process.env.HOME = join(TMP_BASE, 'home');
  });

  afterEach(() => {
    process.env.HOME = ORIGINAL_HOME;
    rmSync(TMP_BASE, { recursive: true, force: true });
  });

  it('adds an Anthropic profile, preserves OpenAI profile, and sets current provider', () => {
    const settingsPath = join(TMP_BASE, '.agent', 'settings.json');
    mkdirSync(join(TMP_BASE, '.agent'), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        currentProvider: 'openai',
        providers: {
          openai: {
            type: 'openai',
            model: 'supergemma4-26b-uncensored-v2',
            apiKey: 'lm-studio',
          },
        },
      }),
      'utf8',
    );

    applyProviderConfiguration(
      settingsPath,
      {
        profile: 'anthropic',
        type: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        setCurrent: true,
      },
      // The referenced variable must be set at configure time.
      { env: { ANTHROPIC_API_KEY: 'sk-test-key' } },
    );

    const settings = readJson(settingsPath);
    const providers = settings.providers as Record<string, Record<string, unknown>>;
    expect(settings.currentProvider).toBe('anthropic');
    expect(providers.openai?.model).toBe('supergemma4-26b-uncensored-v2');
    expect(providers.anthropic).toEqual({
      type: 'anthropic',
      model: 'claude-sonnet-4-6',
      apiKey: '$ENV:ANTHROPIC_API_KEY',
    });
  });

  it('writes only the requested settings path', () => {
    const userPath = join(TMP_BASE, '.agent', 'settings.json');
    const claudePath = join(TMP_BASE, '.claude', 'settings.json');

    applyProviderConfiguration(userPath, {
      profile: 'openai',
      type: 'openai',
      model: 'supergemma4-26b-uncensored-v2',
      apiKey: 'lm-studio',
      baseURL: 'http://localhost:1234/v1',
      setCurrent: true,
    });

    expect(existsSync(userPath)).toBe(true);
    expect(existsSync(claudePath)).toBe(false);
  });

  it('persists provider switch only when explicitly applied', () => {
    const settingsPath = join(TMP_BASE, '.agent', 'settings.json');
    mkdirSync(join(TMP_BASE, '.agent'), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant' },
          openai: { type: 'openai', model: 'supergemma4-26b-uncensored-v2' },
        },
      }),
      'utf8',
    );

    applyProviderSwitch(settingsPath, 'openai');

    expect(readJson(settingsPath).currentProvider).toBe('openai');
  });

  it('persists currentProvider when profile is known from merged settings', () => {
    const settingsPath = join(TMP_BASE, '.agent', 'settings.json');

    applyProviderSwitch(settingsPath, 'openai', {
      knownProviders: {
        openai: { type: 'openai', model: 'supergemma4-26b-uncensored-v2' },
      },
    });

    const settings = readJson(settingsPath);
    expect(settings.currentProvider).toBe('openai');
    expect(settings.providers).toBeUndefined();
  });

  it('updates the highest-precedence active provider profile model', () => {
    const userPath = join(TMP_BASE, '.agent', 'settings.json');
    const projectPath = join(TMP_BASE, 'project', '.agent', 'settings.local.json');
    mkdirSync(join(TMP_BASE, '.agent'), { recursive: true });
    mkdirSync(join(TMP_BASE, 'project', '.agent'), { recursive: true });
    writeFileSync(
      userPath,
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant' },
        },
      }),
      'utf8',
    );
    writeFileSync(
      projectPath,
      JSON.stringify({
        currentProvider: 'qwen',
        providers: {
          qwen: { type: 'qwen', model: 'qwen3.6-plus-2026-04-02', apiKey: 'sk-qwen' },
        },
      }),
      'utf8',
    );

    const result = applyActiveModelChange(join(TMP_BASE, 'project'), 'qwen-plus', {
      settingsPaths: [userPath, projectPath],
    });

    expect(result.settingsPath).toBe(projectPath);
    const userSettings = readJson(userPath);
    const projectSettings = readJson(projectPath);
    expect(
      (userSettings.providers as Record<string, Record<string, unknown>>).anthropic?.model,
    ).toBe('claude-sonnet-4-6');
    expect((projectSettings.providers as Record<string, Record<string, unknown>>).qwen?.model).toBe(
      'qwen-plus',
    );
  });

  it('targets the highest-precedence currentProvider document for runtime provider switches', () => {
    const cwd = join(TMP_BASE, 'project');
    const userPath = join(TMP_BASE, 'home', '.agent', 'settings.json');
    const projectPath = join(cwd, '.agent', 'settings.local.json');
    mkdirSync(join(TMP_BASE, 'home', '.agent'), { recursive: true });
    mkdirSync(join(cwd, '.agent'), { recursive: true });
    writeFileSync(
      userPath,
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant' },
        },
      }),
      'utf8',
    );
    writeFileSync(
      projectPath,
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          qwen: { type: 'qwen', model: 'qwen-plus', apiKey: 'sk-qwen' },
        },
      }),
      'utf8',
    );

    const targetPath = resolveProviderSettingsWriteTargetPath(cwd, {
      settingsPaths: [userPath, projectPath],
    });
    applyProviderSwitch(targetPath, 'qwen', {
      knownProviders: {
        qwen: { type: 'qwen', model: 'qwen-plus', apiKey: 'sk-qwen' },
      },
    });

    expect(targetPath).toBe(projectPath);
    expect(readJson(userPath).currentProvider).toBe('anthropic');
    expect(readJson(projectPath).currentProvider).toBe('qwen');
    expect(readProviderSettings(cwd).name).toBe('qwen');
    expect(readProviderSettings(cwd).model).toBe('qwen-plus');
  });

  it('updates the provider override profile model resolved by the next session', () => {
    const cwd = join(TMP_BASE, 'project');
    const settingsPath = join(cwd, '.agent', 'settings.json');
    mkdirSync(join(cwd, '.agent'), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant' },
          openai: {
            type: 'openai',
            model: 'gpt-4.1-mini',
            apiKey: 'lm-studio',
            baseURL: 'http://localhost:1234/v1',
          },
        },
      }),
      'utf8',
    );

    const result = applyActiveModelChange(cwd, 'gpt-4.1', {
      providerOverride: 'openai',
    });

    const settings = readJson(settingsPath);
    const providers = settings.providers as Record<string, Record<string, unknown>>;
    expect(result.profileName).toBe('openai');
    expect(providers.anthropic?.model).toBe('claude-sonnet-4-6');
    expect(providers.openai?.model).toBe('gpt-4.1');
    expect(readProviderSettings(cwd, { providerOverride: 'openai' }).model).toBe('gpt-4.1');
  });

  it('updates the current provider profile model resolved by the next session', () => {
    const cwd = join(TMP_BASE, 'project');
    const settingsPath = join(cwd, '.agent', 'settings.json');
    mkdirSync(join(cwd, '.agent'), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        currentProvider: 'anthropic',
        providers: {
          anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant' },
        },
      }),
      'utf8',
    );

    applyActiveModelChange(cwd, 'claude-opus-4-6');

    expect(readProviderSettings(cwd).model).toBe('claude-opus-4-6');
  });

  it('throws when trying to update model without currentProvider configured', () => {
    const cwd = join(TMP_BASE, 'project');
    const settingsPath = join(cwd, '.agent', 'settings.json');
    mkdirSync(join(cwd, '.agent'), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        provider: {
          name: 'openai',
          model: 'gpt-4.1-mini',
          apiKey: 'lm-studio',
          baseURL: 'http://localhost:1234/v1',
        },
      }),
      'utf8',
    );

    expect(() => applyActiveModelChange(cwd, 'gpt-4.1')).toThrow('no active provider profile');
  });
});

describe('explicit provider settings scope', () => {
  it('selects the last authorized store in the requested scope and refuses a missing one', () => {
    const first = createNodeHostSettingsStore('user', join(TMP_BASE, 'first.json'));
    const last = createNodeHostSettingsStore('user', join(TMP_BASE, 'last.json'));
    const managed = createNodeHostSettingsStore('managed', join(TMP_BASE, 'managed.json'));
    const stores = [first, last, managed];
    expect(resolveProviderSettingsWriteTarget(stores, 'user')).toBe(last);
    expect(() => resolveProviderSettingsWriteTarget(stores, 'project-local')).toThrow(
      'No authorized project-local settings store is available.',
    );
  });
});
