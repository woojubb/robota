import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IProviderDefinition } from '@robota-sdk/agent-core';
import { SystemCommandExecutor } from '@robota-sdk/agent-framework';
import type {
  ICommandHostContext,
  IOrgPolicy,
  IProviderCommandSettingsAdapter,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';
import { createProviderCommandModule } from '../provider-command-module.js';
import { scriptedContext } from './scripted-interaction.js';
import { createTestCommandHost } from '@robota-sdk/agent-framework/testing';

const providerDefinitions: readonly IProviderDefinition[] = [
  {
    type: 'anthropic',
    displayName: 'Anthropic',
    defaults: { model: 'claude-sonnet-4-6', apiKey: '$ENV:ANTHROPIC_API_KEY' },
    setupSteps: [
      { key: 'apiKey', title: 'Anthropic API key', masked: true },
      { key: 'model', title: 'Anthropic model', defaultValue: 'claude-sonnet-4-6' },
    ],
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
  {
    type: 'openai',
    displayName: 'OpenAI',
    defaults: { model: 'gpt-4o', apiKey: '$ENV:OPENAI_API_KEY' },
    setupSteps: [
      { key: 'apiKey', title: 'OpenAI API key', masked: true },
      { key: 'model', title: 'OpenAI model', defaultValue: 'gpt-4o' },
    ],
    requiresApiKey: true,
    createProvider: () => {
      throw new Error('not used');
    },
  },
];

function createSettingsAdapter(
  merged: TProviderSettingsDocument,
  target: TProviderSettingsDocument = {},
): { adapter: IProviderCommandSettingsAdapter } {
  let writable = target;
  return {
    adapter: {
      readMergedSettings: () => merged,
      readTargetSettings: () => writable,
      writeTargetSettings: (next) => {
        writable = next;
      },
    },
  };
}

function createExecutor(
  adapter: IProviderCommandSettingsAdapter,
  orgPolicy?: IOrgPolicy,
): SystemCommandExecutor {
  // The host's environment: these cases stub variables in `process.env`, and a command module that is
  // handed no environment reads every reference as unset.
  const module = createProviderCommandModule({
    providerDefinitions,
    settings: adapter,
    orgPolicy,
    env: process.env,
  });
  return new SystemCommandExecutor([...(module.systemCommands ?? [])]);
}

/** Context with no interactive renderer attached (headless/automation). */
const headlessContext = createTestCommandHost();

describe('org policy enforcement in provider commands', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it('blocks /provider switch when target is not in allowedProviders', async () => {
    const { adapter } = createSettingsAdapter({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6' },
        openai: { type: 'openai', model: 'gpt-4o' },
      },
    });
    const orgPolicy: IOrgPolicy = {
      allowedProviders: ['anthropic'],
      adminContact: 'admin@example.com',
    };

    const result = await createExecutor(adapter, orgPolicy).execute(
      'provider',
      headlessContext,
      'switch openai',
    );

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('"openai" is not allowed');
    expect(result?.message).toContain('admin@example.com');
    expect(result?.hostActions).toBeUndefined();
  });

  it('allows /provider switch when target is in allowedProviders', async () => {
    // The switch now validates the target profile against `providerDefinitions` before
    // writing anything, the same way the hot-swap it triggers would build the provider — so the
    // profile needs a resolvable credential, same as a real one would.
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const { adapter } = createSettingsAdapter({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-sonnet-4-6' },
        openai: { type: 'openai', model: 'gpt-4o' },
      },
    });
    const orgPolicy: IOrgPolicy = { allowedProviders: ['anthropic', 'openai'] };

    const result = await createExecutor(adapter, orgPolicy).execute(
      'provider',
      headlessContext,
      'switch openai',
    );

    expect(result?.success).toBe(true);
    expect(result?.hostActions).toBeUndefined();
  });

  it('rejects plaintext API key during edit when requireApiKeyFromEnv is true', async () => {
    const { adapter } = createSettingsAdapter({
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'claude-sonnet-4-6',
          apiKey: 'sk-existing-key',
        },
      },
    });
    const orgPolicy: IOrgPolicy = { requireApiKeyFromEnv: true, adminContact: 'sec@example.com' };

    // Anthropic has 2 setup steps: apiKey then model
    const { context } = scriptedContext([
      { type: 'answer', values: ['anthropic'] },
      { type: 'answer', values: ['edit'] },
      { type: 'answer', values: [], text: 'sk-plaintext-key' },
      { type: 'answer', values: [], text: 'claude-sonnet-4-6' },
    ]);
    const completed = await createExecutor(adapter, orgPolicy).execute('provider', context, 'list');

    expect(completed?.success).toBe(false);
    expect(completed?.message).toContain('environment variable references');
    expect(completed?.message).toContain('sec@example.com');
  });

  it('allows env-ref API key during edit when requireApiKeyFromEnv is true', async () => {
    vi.stubEnv('ORG_TEST_KEY', 'sk-test-resolved-value');
    const { adapter } = createSettingsAdapter({
      currentProvider: 'anthropic',
      providers: {
        anthropic: {
          type: 'anthropic',
          model: 'claude-sonnet-4-6',
          apiKey: 'sk-existing-key',
        },
      },
    });
    const orgPolicy: IOrgPolicy = { requireApiKeyFromEnv: true };

    const { context } = scriptedContext([
      { type: 'answer', values: ['anthropic'] },
      { type: 'answer', values: ['edit'] },
      { type: 'answer', values: [], text: '$ENV:ORG_TEST_KEY' },
      { type: 'answer', values: [], text: 'claude-opus-4-5' },
    ]);
    const completed = await createExecutor(adapter, orgPolicy).execute('provider', context, 'list');

    expect(completed?.success).toBe(true);
  });

  it('refuses a literal key during edit for a definition that holds credentials by reference', async () => {
    vi.stubEnv('HELD_KEY', 'resolved-value');
    const held: IProviderDefinition = {
      type: 'held',
      displayName: 'Held',
      defaults: { model: 'm' },
      setupSteps: [{ key: 'apiKey', title: 'Held key', masked: true }],
      credentialRequirement: { anyOf: ['apiKey'], held: 'reference' },
      createProvider: () => {
        throw new Error('not used');
      },
    };
    const merged: TProviderSettingsDocument = {
      currentProvider: 'held',
      providers: { held: { type: 'held', model: 'm', apiKey: '$ENV:HELD_KEY' } },
    };
    const writes: TProviderSettingsDocument[] = [];
    const module = createProviderCommandModule({
      providerDefinitions: [held],
      settings: {
        readMergedSettings: () => merged,
        readTargetSettings: () => merged,
        writeTargetSettings: (next) => writes.push(next),
      },
      env: process.env,
    });
    const { context, requests } = scriptedContext([
      { type: 'answer', values: ['held'] },
      { type: 'answer', values: ['edit'] },
      { type: 'answer', values: [], text: 'literal-secret' },
      { type: 'answer', values: [], text: '$ENV:HELD_KEY' },
    ]);

    const completed = await new SystemCommandExecutor([...(module.systemCommands ?? [])]).execute(
      'provider',
      context,
      'list',
    );

    expect(completed?.success).toBe(true);
    expect(requests[3]?.description).toContain('environment reference');
    expect(JSON.stringify(writes)).not.toContain('literal-secret');
    expect(writes[0]?.providers?.held?.apiKey).toBe('$ENV:HELD_KEY');
  });
});
