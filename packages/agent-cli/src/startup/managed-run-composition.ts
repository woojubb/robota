/**
 * What a session needs besides its provider when the provider runs its own loop (a managed run): the
 * durable journal the run is recorded in, and the model-step provider the host's side requests (naming,
 * permission classification) go to instead. Both are explicit: the journal is the product's own store,
 * and the helper is the provider profile the user named in the `helperProvider` setting, never one
 * inferred from the main provider, the environment or a default.
 */

import { createProviderFromConfig, isManagedRunProvider } from '@robota-sdk/agent-core';
import { readProviderSettings } from '@robota-sdk/agent-framework';

import { createProductExecutionJournalStore } from '../product/session-stores.js';

import type {
  IAIProvider,
  IProviderDefinition,
  TExecutionProvider,
  TProviderCredentialResolver,
} from '@robota-sdk/agent-core';
import type { IOrgPolicy, TSettingsSource } from '@robota-sdk/agent-framework';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';
import type { ICliRuntimeContext } from '../product/runtime-context.js';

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
  readonly providerDefinitions: readonly IProviderDefinition[];
  readonly resolveProviderCredential?: TProviderCredentialResolver;
}

export interface IManagedRunComposition {
  readonly executionJournals?: IExecutionJournalStore;
  readonly helperProvider?: IAIProvider;
  readonly notice?: string;
}

async function resolveHelperProvider(
  input: IManagedRunCompositionInput,
  profile: string,
): Promise<Pick<IManagedRunComposition, 'helperProvider' | 'notice'>> {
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
    return { helperProvider: createProviderFromConfig(resolved, input.providerDefinitions) };
  } catch (error) {
    // An explicit helper that cannot be built must not silently become no helper.
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Setting "${HELPER_PROVIDER_SETTING_KEY}" names "${profile}": ${reason}`, {
      cause: error,
    });
  }
}

/**
 * The managed-run session options of one run. The journal goes to every session that keeps its
 * conversation, a model-step one included: it never writes there, but it is what finds an execution a
 * managed run left unfinished and refuses to continue behind it. It is absent where the process seals
 * its conversations and where the run persists none. The helper is built only for a managed provider,
 * the one case its side requests would otherwise have nowhere to go.
 */
export async function composeManagedRun(
  input: IManagedRunCompositionInput,
): Promise<IManagedRunComposition> {
  const executionJournals = input.noSessionPersistence
    ? undefined
    : createProductExecutionJournalStore(input.productRuntime);
  const profile = input.safeMode ? undefined : input.userSettings[HELPER_PROVIDER_SETTING_KEY];
  const helper =
    isManagedRunProvider(input.provider) && typeof profile === 'string' && profile.trim() !== ''
      ? await resolveHelperProvider(input, profile.trim())
      : {};
  return { ...(executionJournals !== undefined ? { executionJournals } : {}), ...helper };
}
