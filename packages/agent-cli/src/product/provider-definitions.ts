import { isManagedRunProvider, ManagedRunUnavailableError } from '@robota-sdk/agent-core';
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';
import {
  createNativeRuntimeProviderDefinition,
  NATIVE_RUNTIME_PROVIDER_TYPE,
} from '@robota-sdk/agent-provider-native-runtime';
import { readMergedProviderSettings, type TSettingsSource } from '@robota-sdk/agent-framework';

import type { INativeRuntimeProviderOptions } from '@robota-sdk/agent-provider-native-runtime';
import type { IProviderDefinition, TProviderDefinition } from '@robota-sdk/agent-core';
import type { TConfigEnvironment } from '@robota-sdk/product-config';

/**
 * The product's built-in provider registry, in one place for the parent session, the commands that read
 * provider metadata, and the child-process subagent worker, so all of them build the same providers.
 *
 * It is the built-in set plus one product choice: model-native web search is on for a profile that
 * does not mention `nativeWebTools`, wherever its definition declares native web search for that
 * profile. The SDK building blocks stay neutral — a provider only searches when its profile says so —
 * and this is where the product says so by default. A profile that sets `nativeWebTools` (including
 * `{ "webSearch": false }`) is used as written.
 *
 * Callers must not route this through `startCli({ providerDefinitions })`: a caller-supplied set
 * makes child-process subagents non-reproducible, and this one is the product's own.
 */
export function productProviderDefinitions(): readonly IProviderDefinition[] {
  return createDefaultProviderDefinitions().map((definition) =>
    definition.nativeWebTools === undefined ? definition : withNativeWebSearchDefault(definition),
  );
}

/** A configured root opts in. Keep saved profiles recognizable even if that root is no longer set. */
export function conversationProviderDefinitions(
  environment: TConfigEnvironment,
  settingsSources: readonly TSettingsSource[],
  restartStorage?: INativeRuntimeProviderOptions['restartStorage'],
): readonly TProviderDefinition[] {
  const definitions = productProviderDefinitions();
  const nativeRoot = environment['NATIVE_RUNTIME_ROOT'];
  const loopbackEndpoint = environment['NATIVE_RUNTIME_LOOPBACK_ENDPOINT'];
  if (!nativeRoot?.trim()) {
    const settings = readMergedProviderSettings(settingsSources);
    if (
      settings.provider?.name !== NATIVE_RUNTIME_PROVIDER_TYPE &&
      !Object.values(settings.providers ?? {}).some(
        ({ type }) => type === NATIVE_RUNTIME_PROVIDER_TYPE,
      )
    )
      return definitions;
  }
  return [
    ...definitions,
    createNativeRuntimeProviderDefinition({
      nativeRoot,
      ...(loopbackEndpoint === undefined ? {} : { loopbackEndpoint }),
      ...(restartStorage === undefined ? {} : { restartStorage }),
    }),
  ];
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
