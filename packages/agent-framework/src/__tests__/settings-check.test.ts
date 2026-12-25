import { mkdirSync, rmSync, writeFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

import { checkNodeHostSettingsFile } from '../command-api/provider/node-host-settings-check.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'agent-settings-check-test-')));
const providerDefinitions: readonly IProviderDefinition[] = [
  {
    type: 'openai',
    defaults: {
      model: 'supergemma4-26b-uncensored-v2',
      apiKey: 'lm-studio',
      baseURL: 'http://localhost:1234/v1',
    },
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
  {
    type: 'anthropic',
    defaults: { model: 'claude-sonnet-4-6' },
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
  {
    type: 'qwen',
    defaults: {
      model: 'qwen-plus',
      apiKey: '$ENV:DASHSCOPE_API_KEY',
    },
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
];

function writeJson(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
}

describe('checkNodeHostSettingsFile', () => {
  // The check resolves a key reference in this process's environment, where a developer has keys.
  beforeEach(() => {
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'DASHSCOPE_API_KEY']) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(TMP_BASE, { recursive: true, force: true });
  });

  it('returns missing when the file does not exist', () => {
    expect(checkNodeHostSettingsFile(join(TMP_BASE, 'missing.json'))).toBe('missing');
  });

  it('returns incomplete for an empty file', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeFileSync(path, '', 'utf8');

    expect(checkNodeHostSettingsFile(path)).toBe('incomplete');
  });

  it('returns corrupt for invalid JSON', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeFileSync(path, '{', 'utf8');

    expect(checkNodeHostSettingsFile(path)).toBe('corrupt');
  });

  it('accepts legacy provider config with an apiKey', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      provider: {
        name: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKey: '$ENV:ANTHROPIC_API_KEY',
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('valid');
  });

  it('accepts an OpenAI-compatible profile without a real API key', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      currentProvider: 'openai',
      providers: {
        openai: {
          type: 'openai',
          model: 'supergemma4-26b-uncensored-v2',
          baseURL: 'http://localhost:1234/v1',
        },
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('valid');
  });

  it('returns incomplete when currentProvider points to a profile without usable provider data', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'claude-sonnet-4-6',
        },
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('incomplete');
  });

  it('returns incomplete for an Anthropic profile with only a non-api-key credential field', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'claude-sonnet-4-6',
          authToken: '$ENV:ANTHROPIC_AUTH_TOKEN',
        },
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('incomplete');
  });

  it('does not let legacy provider config mask an unusable active provider profile', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      currentProvider: 'qwen',
      providers: {
        qwen: {
          type: 'qwen',
          model: 'qwen-plus',
          apiKey: '$ENV:DASHSCOPE_API_KEY',
        },
      },
      provider: {
        name: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKey: 'sk-ant-test',
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('incomplete');
  });

  it('returns incomplete when a required API key environment reference is unset', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      currentProvider: 'qwen',
      providers: {
        qwen: {
          type: 'qwen',
          model: 'qwen-plus',
          apiKey: '$ENV:DASHSCOPE_API_KEY',
        },
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('incomplete');
  });

  it('accepts a required API key environment reference when it resolves', () => {
    vi.stubEnv('DASHSCOPE_API_KEY', 'dashscope-key');
    mkdirSync(TMP_BASE, { recursive: true });
    const path = join(TMP_BASE, 'settings.json');
    writeJson(path, {
      currentProvider: 'qwen',
      providers: {
        qwen: {
          type: 'qwen',
          model: 'qwen-plus',
          apiKey: '$ENV:DASHSCOPE_API_KEY',
        },
      },
    });

    expect(checkNodeHostSettingsFile(path, providerDefinitions)).toBe('valid');
  });
});
