import { isManagedRunProvider, ManagedRunUnavailableError } from '@robota-sdk/agent-core';
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';
import { NATIVE_RUNTIME_PROVIDER_TYPE } from '@robota-sdk/agent-provider-native-runtime';
import { readMergedProviderSettings, type TSettingsSource } from '@robota-sdk/agent-framework';

import { productJournalStorage, type IProductJournalStorage } from './session-stores.js';

import type { IProviderDefinition, TProviderDefinition } from '@robota-sdk/agent-core';
import type { TConfigEnvironment } from '@robota-sdk/product-config';
import type { IStartCliOptions } from '../startup/cli-options-types.js';
import type { ICliRuntimeContext } from './runtime-context.js';

/** What the product hands an entry's definition factory. */
export interface IProductDefinitionInputs {
  readonly environment: TConfigEnvironment;
  /** Where a managed run restarts from; present only for a plain, persisted run. */
  readonly sessionStorage?: IProductJournalStorage;
}

/** What an entry adds to the product's own provider set. */
export interface IProviderAdditions {
  /** Definitions the entry adds; the product's own set stays the product's and is not marked caller-supplied. */
  readonly definitions: (inputs: IProductDefinitionInputs) => readonly TProviderDefinition[];
  /** Environment variables those definitions are composed from; every child and restart environment carries them. */
  readonly childEnvironment?: readonly string[];
}

/**
 * The product's provider registry, in one place for the parent session, the commands that read
 * provider metadata, and the child-process subagent worker, so all of them build the same providers.
 *
 * It is the built-in set, plus the definitions an entry adds, plus one product choice: model-native
 * web search is on for a profile that does not mention `nativeWebTools`, wherever its definition
 * declares native web search for that profile. The SDK building blocks stay neutral — a provider
 * only searches when its profile says so — and this is where the product says so by default. A
 * profile that sets `nativeWebTools` (including `{ "webSearch": false }`) is used as written.
 *
 * Callers must not route this through `startCli({ providerDefinitions })`: a caller-supplied set
 * makes child-process subagents non-reproducible, and this one is the product's own. An entry adds
 * its definitions through `startCli({ providerAdditions })`, which keeps the set reproducible.
 */
export function productProviderDefinitions(
  additions: readonly TProviderDefinition[] = [],
): readonly TProviderDefinition[] {
  return [
    ...createDefaultProviderDefinitions().map((definition) =>
      definition.nativeWebTools === undefined ? definition : withNativeWebSearchDefault(definition),
    ),
    ...additions,
  ];
}

/**
 * The definitions of one invocation: the caller's own set when `startCli` was given one, otherwise
 * the product's registry with what the entry added. Every site that lists or builds providers takes
 * this, so they all see the same set for a profile. Only the session that runs conversations passes
 * `persistsSession`: it is the one place the journal storage is asked for, which a command that
 * holds no key holder (secure mode) cannot answer.
 */
export function startProviderDefinitions(
  options: Pick<IStartCliOptions, 'providerDefinitions' | 'providerAdditions'>,
  runtime: ICliRuntimeContext,
  persistsSession = false,
): readonly TProviderDefinition[] {
  if (options.providerDefinitions !== undefined) return options.providerDefinitions;
  const sessionStorage = productJournalStorage(runtime, persistsSession);
  return productProviderDefinitions(
    options.providerAdditions?.definitions({
      environment: runtime.environment,
      ...(sessionStorage === undefined ? {} : { sessionStorage }),
    }),
  );
}

/** Check the selected native install before generic startup checks whether its credential is usable. */
export function assertSelectedNativeRuntimeInstalled(
  profileOverride: string | undefined,
  definitions: readonly TProviderDefinition[],
  settingsSources: readonly TSettingsSource[],
): void {
  const native = definitions.find(({ type }) => type === NATIVE_RUNTIME_PROVIDER_TYPE);
  if (
    native === undefined ||
    !('assertInstalled' in native) ||
    typeof native.assertInstalled !== 'function'
  )
    return;
  const settings = readMergedProviderSettings(settingsSources);
  const profile = profileOverride ?? settings.currentProvider;
  const type =
    profile === undefined ? settings.provider?.name : settings.providers?.[profile]?.type;
  if (type === NATIVE_RUNTIME_PROVIDER_TYPE) native.assertInstalled(profile ?? type);
}

/** `definition` with `nativeWebTools: { webSearch: true }` filled into profiles that omit the key. */
function withNativeWebSearchDefault(definition: IProviderDefinition): IProviderDefinition {
  return {
    ...definition,
    createProvider: (config) =>
      definition.createProvider(
        config.options?.['nativeWebTools'] === undefined &&
          definition.nativeWebTools?.(config, process.env).includes('webSearch') === true
          ? { ...config, options: { ...config.options, nativeWebTools: { webSearch: true } } }
          : config,
      ),
  };
}

/**
 * `definitions` for a use that sends model requests itself (a subagent, a workflow author, a session
 * with no durable journal). A definition cannot say what kind of provider it builds until it builds
 * one, so a managed provider is refused there, with the reason, rather than handed on to fail later.
 */
export function modelStepProviderDefinitions(
  definitions: readonly TProviderDefinition[],
): readonly IProviderDefinition[] {
  return definitions.map((definition) => ({
    ...definition,
    createProvider: (config) => {
      const provider = definition.createProvider(config);
      if (isManagedRunProvider(provider))
        throw new ManagedRunUnavailableError(
          provider.name,
          'it runs whole turns itself, and this use sends model requests',
        );
      return provider;
    },
  }));
}
