/**
 * What a session needs besides its provider when the provider runs its own loop (a managed run): the
 * durable journal the run is recorded in, and the model-step provider the host's side requests (naming,
 * permission classification) go to instead. Both are explicit: the journal is the product's own store,
 * and the helper is the provider profile the user named in the `helperProvider` setting, never one
 * inferred from the main provider, the environment or a default. The provider and this execution are
 * one value, the framework's session provider options, which every surface hands on by reference.
 */

import {
  createProviderFromConfig,
  isManagedRunProvider,
  modelStepProvider,
} from '@robota-sdk/agent-core';
import { readProviderSettings } from '@robota-sdk/agent-framework';

import { createProductExecutionJournalStore } from '../product/session-stores.js';

import type {
  IAIProvider,
  TProviderDefinition,
  TExecutionProvider,
  TProviderCredentialResolver,
} from '@robota-sdk/agent-core';
import type {
  ICommandModule,
  IOrgPolicy,
  TEffortSelection,
  TSessionProviderOptions,
  TSettingsSource,
} from '@robota-sdk/agent-framework';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { IRunScope } from './run-scope.js';

/** The user-settings key naming the provider profile that serves a managed session's side requests. */
export const HELPER_PROVIDER_SETTING_KEY = 'helperProvider';

export interface IManagedRunCompositionInput {
  readonly productRuntime: ICliRuntimeContext;
  readonly provider: TExecutionProvider;
  /** `--no-session-persistence`: the run leaves no conversation-derived data, so it keeps no journal. */
  readonly noSessionPersistence: boolean;
  readonly userSettings: Record<string, unknown>;
  /** Safe mode starts without saved customizations, so the saved helper is not applied. */
  readonly safeMode: boolean;
  readonly orgPolicy: IOrgPolicy | null | undefined;
  readonly settingsSources: readonly TSettingsSource[];
  readonly providerDefinitions: readonly TProviderDefinition[];
  readonly resolveProviderCredential?: TProviderCredentialResolver;
  /** Closes the helper provider, built here, when the run ends. */
  readonly scope: IRunScope;
}

export interface IManagedRunComposition {
  /**
   * The provider with its execution, for every session of the run. The CLI built the provider and
   * closes it when the run ends, so the sessions borrow it.
   */
  readonly providerOptions: TSessionProviderOptions;
  readonly notice?: string;
}

interface IHelperResolution {
  readonly helperProvider?: IAIProvider;
  readonly notice?: string;
}

async function resolveHelperProvider(
  input: IManagedRunCompositionInput,
  profile: string,
): Promise<IHelperResolution> {
  const allowed = input.orgPolicy?.allowedProviders;
  if (allowed !== undefined && !allowed.includes(profile)) {
    return {
      notice: `Helper provider "${profile}" is not allowed by your organization policy; starting without it.`,
    };
  }
  try {
    const settings = readProviderSettings(input.settingsSources, {
      providerOverride: profile,
      providerDefinitions: input.providerDefinitions,
      env: input.productRuntime.environment,
    });
    const resolved =
      input.resolveProviderCredential === undefined
        ? settings
        : await input.resolveProviderCredential(settings);
    const helper = modelStepProvider(
      createProviderFromConfig(resolved, input.providerDefinitions),
      'the helper provider',
    );
    input.scope.add('Helper provider', () => closeRunProvider(helper));
    return { helperProvider: helper };
  } catch (error) {
    // An explicit helper that cannot be built must not silently become no helper.
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Setting "${HELPER_PROVIDER_SETTING_KEY}" names "${profile}": ${reason}`, {
      cause: error,
    });
  }
}

/**
 * The provider and its execution as the framework seam takes them. A managed provider cannot run
 * without the journal its turns are recorded in, so a run that keeps none refuses it here, at start,
 * rather than writing a managed turn in plain text; a model-step provider takes no helper.
 */
function sessionProviderOptions(
  provider: TExecutionProvider,
  journals: IExecutionJournalStore | undefined,
  helperProvider: IAIProvider | undefined,
): TSessionProviderOptions {
  if (!isManagedRunProvider(provider))
    return {
      provider,
      execution: {
        providerOwnership: 'borrowed',
        ...(journals !== undefined ? { journals } : {}),
      },
    };
  if (journals === undefined)
    throw new Error(
      `Provider "${provider.name}" runs whole turns itself and records them in a durable journal, which this run keeps none of (it persists no session, or it seals its conversations).`,
    );
  return {
    provider,
    execution: {
      journals,
      providerOwnership: 'borrowed',
      ...(helperProvider !== undefined ? { helperProvider } : {}),
    },
  };
}

/**
 * The provider options of one run. The journal goes to every session that keeps its conversation, a
 * model-step one included: it never writes there, but it is what finds an execution a managed run
 * left unfinished and refuses to continue behind it. It is absent where the process seals its
 * conversations and where the run persists none. The helper is built only for a managed provider,
 * the one case its side requests would otherwise have nowhere to go.
 */
export async function composeManagedRun(
  input: IManagedRunCompositionInput,
): Promise<IManagedRunComposition> {
  const executionJournals = createProductExecutionJournalStore(
    input.productRuntime,
    !input.noSessionPersistence,
  );
  const profile = input.safeMode ? undefined : input.userSettings[HELPER_PROVIDER_SETTING_KEY];
  const helper: IHelperResolution =
    isManagedRunProvider(input.provider) && typeof profile === 'string' && profile.trim() !== ''
      ? await resolveHelperProvider(input, profile.trim())
      : {};
  return {
    providerOptions: sessionProviderOptions(
      input.provider,
      executionJournals,
      helper.helperProvider,
    ),
    ...(helper.notice !== undefined ? { notice: helper.notice } : {}),
  };
}

/**
 * Closes the provider the CLI built for the run, once the run is over. Best effort: a provider that
 * fails to close must not hide how the run itself ended, so the failure is reported and swallowed.
 */
export async function closeRunProvider(provider: TExecutionProvider): Promise<void> {
  try {
    await provider.close?.();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Provider "${provider.name}" did not close cleanly: ${reason}\n`);
  }
}

/**
 * The command modules a session on `provider` offers. A module that needs the agent runtime starts
 * subagents, and a subagent sends model requests a managed provider does not answer, so those
 * modules are left out of a managed session and their commands named, instead of failing the
 * session at startup.
 */
export function commandModulesForProvider(
  provider: TExecutionProvider,
  modules: readonly ICommandModule[],
): { readonly modules: readonly ICommandModule[]; readonly withheldCommands: readonly string[] } {
  if (!isManagedRunProvider(provider)) return { modules, withheldCommands: [] };
  const needsRuntime = (module: ICommandModule): boolean =>
    module.sessionRequirements?.includes('runtime') === true;
  return {
    modules: modules.filter((module) => !needsRuntime(module)),
    withheldCommands: modules
      .filter(needsRuntime)
      .flatMap((module) => module.systemCommands?.map((command) => `/${command.name}`) ?? []),
  };
}

/**
 * The effort a session on `provider` starts with. `auto` asks for no effort setting, and a managed
 * provider runs its loop without one, so it starts with none; an effort someone chose still reaches
 * the session, which refuses a managed turn it cannot honor instead of dropping the choice.
 */
export function startupEffortFor(
  provider: TExecutionProvider,
  selection: TEffortSelection | undefined,
): TEffortSelection | undefined {
  return isManagedRunProvider(provider) && selection === 'auto' ? undefined : selection;
}
