import {
  findProviderDefinition,
  getIncompatibleCredentialMessage,
  getProviderCredentialRequirement,
} from '@robota-sdk/agent-core';
import {
  checkSettingsDocument,
  getProviderProfileCredentialMismatch,
  ProviderConfigError,
  readMergedProviderSettings,
  resolveEnvDefaultProvider,
  applyProviderConfiguration,
  resolveProviderSettingsWriteTarget,
  WorkspaceAuthorityRequiredError,
} from '@robota-sdk/agent-framework';

import { runOnboardingBranch } from './provider-onboarding.js';
import { createProviderSetupFlow } from './provider-setup-flow.js';
import {
  hasProviderConnectionMethods,
  runProviderConnectionSetup,
} from './provider-connection-setup.js';
import { createProviderPromptInteraction } from './provider-prompt-interaction.js';
import {
  formatProviderSetupSelectionPrompt,
  resolveProviderSetupSelection,
  runProviderSetupPromptFlow,
  type TPromptInput,
} from './provider-setup-flow.js';

import type { TProviderDefinition, IUserInteraction } from '@robota-sdk/agent-core';
import type { ITerminalOutput } from '@robota-sdk/agent-core';
import type {
  ISettingsDocumentStore,
  TSettingsScope,
  TSettingsSource,
  IProviderConnectionHost,
  IOrgPolicy,
  TProviderEnvironment,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';

export interface IProviderStartupContext {
  provider?: string;
  settingsScope?: TSettingsScope;
  settingsSources: readonly TSettingsSource[];
  settingsStores: readonly ISettingsDocumentStore[];
  /** Selected host environment (a snapshot map or a resolver) for configure-time credential reference checks. */
  env?: TProviderEnvironment;
  connectionHost?: IProviderConnectionHost;
  orgPolicy?: IOrgPolicy;
  interaction?: IUserInteraction;
}

export interface IEnsureProviderConfigOptions {
  formatError: (defs: readonly TProviderDefinition[]) => string;
  isInteractive?: () => boolean;
  /**
   * The environment env-default synthesis and the credential check read: a map or a resolver. Absent,
   * every `$ENV:` reference and default credential variable reads as unset, so none is found.
   */
  env?: TProviderEnvironment;
}

export async function runProviderStartupSetup(
  cwd: string,
  ctx: IProviderStartupContext,
  promptInput: TPromptInput,
  terminal: ITerminalOutput,
  providerDefinitions: readonly TProviderDefinition[],
): Promise<void> {
  const onboarding = await runOnboardingBranch(
    promptInput,
    terminal,
    providerDefinitions.some((definition) => definition.type === 'openrouter'),
  );
  const access = resolveSettingsAccess(ctx);
  const existingProfileNames = Object.keys(
    readMergedProviderSettings(access.sources).providers ?? {},
  );
  const settingsStore = selectSettingsStore(access.stores, ctx.settingsScope);

  let type: string;
  if (onboarding.preselectedType !== undefined) {
    type = onboarding.preselectedType;
  } else {
    const providerChoice = await promptInput(
      formatProviderSetupSelectionPrompt(providerDefinitions),
    );
    type = resolveProviderSetupSelection(providerChoice, providerDefinitions);
  }

  const setupOptions = {
    providerDefinitions,
    env: ctx.env,
    connectionHost: ctx.connectionHost,
    orgPolicy: ctx.orgPolicy,
    settings: {
      readMergedSettings: () => readMergedProviderSettings(access.sources),
      readTargetSettings: () => settingsStore.read() as TProviderSettingsDocument,
      writeTargetSettings: (settings: TProviderSettingsDocument) => settingsStore.write(settings),
    },
  };
  if (hasProviderConnectionMethods(type, setupOptions)) {
    const definitions =
      ctx.interaction === undefined
        ? providerDefinitions.map((definition) => ({
            ...definition,
            connectionMethods: definition.connectionMethods?.filter(
              (method) => method !== 'browser',
            ),
          }))
        : providerDefinitions;
    if (ctx.interaction === undefined)
      terminal.writeLine(
        'Browser connection is unavailable here. API key setup remains available.',
      );
    const result = await runProviderConnectionSetup(
      ctx.interaction ?? createProviderPromptInteraction(promptInput),
      createProviderSetupFlow(type, definitions, { existingProfileNames }),
      { ...setupOptions, providerDefinitions: definitions },
      false,
    );
    if (!result.success) throw new ProviderConfigError(result.message);
    if (result.hostActions === undefined) return;
  } else {
    const input = await runProviderSetupPromptFlow(type, promptInput, providerDefinitions, {
      existingProfileNames,
    });
    applyProviderConfiguration(settingsStore, input, { providerDefinitions, env: ctx.env });
  }
  const language = await promptInput('  Response language (ko/en/ja/zh, default: en): ');
  if (language) {
    const settings = settingsStore.read();
    settings.language = language;
    settingsStore.write(settings);
  }
  terminal.writeLine(`\n  Config saved to ${settingsStore.displayName}\n`);
}

export async function ensureProviderConfig(
  cwd: string,
  ctx: IProviderStartupContext,
  promptInput: TPromptInput,
  terminal: ITerminalOutput,
  providerDefinitions: readonly TProviderDefinition[],
  options: IEnsureProviderConfigOptions,
): Promise<void> {
  const access = resolveSettingsAccess(ctx);
  const environment = ctx.env ?? options.env;
  const hasUsableSelection = (): boolean => {
    const merged = readMergedProviderSettings(access.sources);
    const selected =
      ctx.provider === undefined ? merged : { ...merged, currentProvider: ctx.provider };
    if (checkSettingsDocument(selected, providerDefinitions, environment) === 'valid') return true;
    const profile =
      selected.currentProvider !== undefined
        ? selected.providers?.[selected.currentProvider]
        : selected.provider && { ...selected.provider, type: selected.provider.name };
    const mismatch = getProviderProfileCredentialMismatch(
      profile,
      providerDefinitions,
      environment,
    );
    if (mismatch !== undefined) throw new ProviderConfigError(mismatch);
    return false;
  };
  if (hasUsableSelection()) return;
  if (ctx.provider === undefined) {
    const fallback = resolveEnvDefaultProvider(providerDefinitions, environment);
    if (fallback !== undefined) {
      const definition = findProviderDefinition(providerDefinitions, fallback.name);
      const mismatch = getIncompatibleCredentialMessage(
        getProviderCredentialRequirement(definition),
        fallback.apiKey,
        fallback.apiKeyEnv,
      );
      if (mismatch !== undefined) throw new ProviderConfigError(mismatch);
      return;
    }
  }
  const checkInteractive = options.isInteractive ?? (() => false);
  if (!checkInteractive()) {
    throw new ProviderConfigError(options.formatError(providerDefinitions));
  }
  await runProviderStartupSetup(
    cwd,
    selectStartupContext({ ...ctx, env: environment }, access.stores),
    promptInput,
    terminal,
    providerDefinitions,
  );
  if (!hasUsableSelection()) {
    throw new ProviderConfigError(options.formatError(providerDefinitions));
  }
}

function resolveSettingsAccess(ctx: IProviderStartupContext): {
  sources: readonly TSettingsSource[];
  stores: readonly ISettingsDocumentStore[];
} {
  if (ctx.settingsSources === undefined || ctx.settingsStores === undefined) {
    throw new Error('Provider startup requires host settings sources and stores.');
  }
  return {
    sources: ctx.settingsSources,
    stores: ctx.settingsStores,
  };
}

function selectSettingsStore(
  stores: readonly ISettingsDocumentStore[],
  scope: TSettingsScope | undefined,
): ISettingsDocumentStore {
  if (scope === undefined) return resolveProviderSettingsWriteTarget(stores);
  const targetScope = scope === 'user' ? 'user' : 'project-local';
  const store = stores.findLast((candidate) => candidate.scope === targetScope);
  if (store !== undefined) return store;
  throw new WorkspaceAuthorityRequiredError(
    `No authorized ${targetScope} settings store is available.`,
  );
}

function selectStartupContext(
  ctx: IProviderStartupContext,
  stores: readonly ISettingsDocumentStore[],
): IProviderStartupContext {
  if (ctx.settingsScope !== undefined || ctx.provider !== undefined) return ctx;
  const currentProviderStore = findHighestPriorityCurrentProviderStore(stores);
  if (currentProviderStore?.kind === 'project') return { ...ctx, settingsScope: 'project-local' };
  return ctx;
}

function findHighestPriorityCurrentProviderStore(
  stores: readonly ISettingsDocumentStore[],
): ISettingsDocumentStore | undefined {
  for (let index = stores.length - 1; index >= 0; index -= 1) {
    const store = stores[index];
    if (store === undefined) continue;
    const settings = store.read();
    if (typeof settings.currentProvider === 'string') {
      return store;
    }
  }
  return undefined;
}
