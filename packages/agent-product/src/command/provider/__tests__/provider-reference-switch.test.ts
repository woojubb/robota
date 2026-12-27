import { expect, it, vi } from 'vitest';
import { requireCapability } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import type { TProviderCredentialResolver } from '@robota-sdk/agent-core';
import { createTestCommandHost } from '@robota-sdk/agent-framework/testing';
import { SystemCommandExecutor } from '@robota-sdk/agent-framework';
import type {
  IProviderCommandModuleOptions,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';
import { executeProviderCommand } from '../provider-command-execution.js';
import { executeModelCommand } from '../../model/model-command.js';
import { createDefaultCommandModules } from '../../default/default-command-modules.js';

function fixture() {
  const initial: TProviderSettingsDocument = {
    currentProvider: 'current',
    providers: {
      current: {
        type: 'current-fixture',
        model: 'current-model',
        apiKey: 'synthetic-existing-key',
      },
      router: {
        type: 'fixture',
        model: 'router-model',
        apiKeyRef: { service: 'fixture', account: 'missing' },
      },
    },
  };
  let settings = initial;
  const resolveCredential = vi.fn<TProviderCredentialResolver>(async () => {
    throw new Error('Saved connection unavailable.');
  });
  const options: IProviderCommandModuleOptions = {
    providerDefinitions: [
      {
        type: 'current-fixture',
        requiresApiKey: false,
        createProvider: () => {
          throw new Error('not used');
        },
      },
      {
        type: 'fixture',
        requiresApiKey: true,
        modelCatalog: [{ id: 'router-model', displayName: 'Router' }],
        createProvider: () => {
          throw new Error('not used');
        },
      },
    ],
    resolveCredential,
    settings: {
      readMergedSettings: () => settings,
      readTargetSettings: () => settings,
      writeTargetSettings: (next) => {
        settings = next;
      },
    },
  };
  return { initial, options, resolveCredential, read: () => settings };
}

it('resolves a stored provider connection before changing the active profile', async () => {
  const { initial, options, resolveCredential, read } = fixture();
  const result = await executeProviderCommand(createTestCommandHost(), 'switch router', options);
  expect(resolveCredential).toHaveBeenCalledOnce();
  expect(result.success).toBe(false);
  expect(read()).toEqual(initial);
});

it.each(['provider', 'model'])(
  'checks the resolved credential before a /%s switch',
  async (command) => {
    const { initial, options, resolveCredential, read } = fixture();
    const message = 'Use a model API key.';
    const write = vi.spyOn(options.settings, 'writeTargetSettings');
    const definition = options.providerDefinitions.find((item) => item.type === 'fixture')!;
    definition.credentialRequirement = {
      anyOf: ['apiKey'],
      incompatible: { environmentNames: [], prefixes: ['subscription-'], message },
    };
    resolveCredential.mockImplementationOnce(async (config) => ({
      ...config,
      apiKey: 'subscription-synthetic-secret',
    }));

    const context = createTestCommandHost({ session: { getModelId: () => 'current-model' } });
    const result =
      command === 'provider'
        ? await executeProviderCommand(context, 'switch router', options)
        : await executeModelCommand(context, 'router-model', options);

    expect(result.success).toBe(false);
    expect(result.message).toContain(message);
    expect(result.message).not.toContain('subscription-synthetic-secret');
    expect(result.hostActions).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    expect(read()).toEqual(initial);
  },
);

it('never sends an incompatible variable to an environment resolver or missing-key hint', async () => {
  const { initial, options } = fixture();
  const definition = options.providerDefinitions.find((item) => item.type === 'fixture')!;
  const message = 'Use a model API key.';
  definition.credentialRequirement = {
    anyOf: ['apiKey'],
    incompatible: { environmentNames: ['SESSION_TOKEN'], prefixes: [], message },
  };
  const router = { type: 'fixture', model: 'router-model', apiKey: '$ENV:SESSION_TOKEN' };
  const env = vi.fn(() => undefined);
  const missingEnvironmentCredentialHint = vi.fn(() => 'Check the variable name.');
  const result = await executeProviderCommand(createTestCommandHost(), 'switch router', {
    ...options,
    env,
    missingEnvironmentCredentialHint,
    settings: {
      ...options.settings,
      readMergedSettings: () => ({ ...initial, providers: { ...initial.providers, router } }),
    },
  });
  expect(result.success).toBe(false);
  expect(result.message).toContain(message);
  expect(missingEnvironmentCredentialHint).not.toHaveBeenCalled();
  expect(env).not.toHaveBeenCalled();
});

it('refuses a switch and an edit of the active profile when the session cannot be reconfigured', async () => {
  const { initial, options, resolveCredential, read } = fixture();
  const writeTargetSettings = vi.fn(options.settings.writeTargetSettings);
  const guarded = { ...options, settings: { ...options.settings, writeTargetSettings } };
  const context = createTestCommandHost({
    overrides: { getUserInteraction: () => ({ ask: async () => ({ type: 'cancelled' }) }) },
    session: {
      getExecutionCapabilities: () => ({
        modelRequests: false,
        requestOptions: false,
        replyStreaming: false,
        compaction: false,
        reconfiguration: false,
        parkedApprovals: false,
        continuation: 'live',
      }),
    },
  });
  const switched = await executeProviderCommand(context, 'switch router', guarded);
  const edited = await executeProviderCommand(context, 'edit current', guarded);
  for (const result of [switched, edited]) {
    expect(result.success).toBe(false);
    expect(result.message).toContain('reconfiguration');
    expect(result.hostActions).toBeUndefined();
  }
  expect(resolveCredential).not.toHaveBeenCalled();
  expect(writeTargetSettings).not.toHaveBeenCalled();
  expect(read()).toEqual(initial);
});

it('resolves a stored connection before persisting a cross-profile model choice', async () => {
  const { initial, options, resolveCredential, read } = fixture();
  const context = createTestCommandHost({ session: { getModelId: () => 'current-model' } });
  const result = await executeModelCommand(context, 'router-model', options);
  expect(resolveCredential).toHaveBeenCalledOnce();
  expect(result.success).toBe(false);
  expect(read()).toEqual(initial);
});

it.each([
  ['agent-command-provider', 'provider', 'switch router'],
  ['agent-command-model', 'model', 'router-model'],
])(
  'forwards the host resolver into %s and retains only the reference after switching',
  async (moduleName, command, args) => {
    const { initial, options, resolveCredential, read } = fixture();
    resolveCredential.mockImplementationOnce(async (config) => ({
      ...config,
      apiKey: 'synthetic-resolved-secret',
    }));
    const { modules } = createDefaultCommandModules({
      cwd: '/fixture',
      userLocalStorageRoot: '/fixture/local',
      providerDefinitions: options.providerDefinitions,
      providerSettingsAdapter: options.settings,
      providerCredentialResolver: resolveCredential,
    });
    const module = modules.find((candidate) => candidate.name === moduleName);
    const executor = new SystemCommandExecutor([...(module?.systemCommands ?? [])]);

    const result = await executor.execute(
      command,
      createTestCommandHost({ session: { getModelId: () => 'current-model' } }),
      args,
    );

    expect(result?.success).toBe(true);
    expect(resolveCredential).toHaveBeenCalledOnce();
    expect(read().currentProvider).toBe('router');
    expect(read().providers?.router).toEqual(initial.providers?.router);
    expect(JSON.stringify([read(), result])).not.toContain('synthetic-resolved-secret');
  },
);

it('/provider switch to a profile that builds a managed provider is refused, closes it and persists nothing', async () => {
  const closed = vi.fn(async () => undefined);
  const built = createScriptedManagedProvider([], { name: 'managed' }).provider;
  Object.assign(built, { close: closed });
  const { initial, options } = fixture();
  let settings: TProviderSettingsDocument = {
    ...initial,
    providers: {
      ...initial.providers,
      managed: { type: 'managed-fixture', model: 'managed-model', apiKey: 'synthetic-key' },
    },
  };
  const before = settings;
  const guarded = {
    ...options,
    providerDefinitions: [
      ...options.providerDefinitions,
      { type: 'managed-fixture', requiresApiKey: false, createProvider: () => built },
    ],
    settings: {
      readMergedSettings: () => settings,
      readTargetSettings: () => settings,
      writeTargetSettings: (next: TProviderSettingsDocument) => {
        settings = next;
      },
    },
  };
  // What the interactive session does with a switch: the provider is built from the saved profile,
  // and the capability statement of the provider decides. A refused provider is closed.
  const switchProvider = vi.fn(async (profile: string) => {
    expect(settings.currentProvider).toBe(profile);
    try {
      requireCapability(built, 'reconfiguration', 'changing the provider');
    } catch (error) {
      await built.close?.();
      throw error;
    }
  });
  const context = createTestCommandHost({ overrides: { switchProvider } });

  const result = await executeProviderCommand(context, 'switch managed', guarded);

  expect(switchProvider).toHaveBeenCalledOnce();
  expect(result.success).toBe(false);
  expect(result.message).toContain('reconfiguration');
  expect(result.hostActions).toBeUndefined();
  expect(closed).toHaveBeenCalledOnce();
  expect(settings).toEqual(before);
});
