import { normalizeProviderConfig } from '@robota-sdk/agent-core';

import { resolveProviderEnvironment } from './provider-environment.js';
import { mergeProviderProfiles, mergeProviderValues } from '../../config/provider-values.js';
import { SettingsParseError } from '../../config/settings-parse-error.js';
import { readSettingsSourceText } from '../../config/settings-source.js';

import type { TProviderEnvironment } from './provider-environment.js';
import type { TProviderSettingsDocument } from './provider-settings.js';
import type { TSettingsSource } from '../../config/settings-source.js';
import type {
  IProviderDefinitionConfig,
  TProviderDefinition,
} from '@robota-sdk/agent-core';

export function readMergedProviderSettingsFromSources(
  sources: readonly TSettingsSource[],
): TProviderSettingsDocument {
  return sources.reduce<TProviderSettingsDocument>((settings, source) => {
    const parsed = readSettingsSource(source);
    if (parsed === undefined) {
      return settings;
    }
    return mergeSettings(settings, parsed);
  }, {});
}

/**
 * A missing file is a non-error (undefined); an EXISTING file that
 * fails to parse throws SettingsParseError — corrupt is never treated as missing.
 */
function readSettingsSource(source: TSettingsSource): TProviderSettingsDocument | undefined {
  const raw = readSettingsSourceText(source, 'load provider settings');
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as TProviderSettingsDocument;
  } catch (error) {
    // allow-fallback: rethrown as typed SettingsParseError — fail-fast, not a fallback
    throw new SettingsParseError(
      source.displayName,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function mergeSettings(
  base: TProviderSettingsDocument,
  override: TProviderSettingsDocument,
): TProviderSettingsDocument {
  return {
    ...base,
    ...override,
    provider: mergeProviderValues(base.provider, override.provider),
    providers:
      base.providers !== undefined || override.providers !== undefined
        ? mergeProviders(base.providers, override.providers)
        : undefined,
  };
}

export function mergeProviders(
  base: TProviderSettingsDocument['providers'],
  override: TProviderSettingsDocument['providers'],
): TProviderSettingsDocument['providers'] {
  return mergeProviderProfiles(base, override);
}

export function resolveActiveProvider(
  settings: TProviderSettingsDocument,
  providerOverride: string | undefined,
  providerDefinitions: readonly TProviderDefinition[],
  environment?: TProviderEnvironment,
): IProviderDefinitionConfig | undefined {
  const resolve = resolveProviderEnvironment(environment);
  const activeProvider = providerOverride ?? settings.currentProvider;
  if (activeProvider !== undefined) {
    const profile = settings.providers?.[activeProvider];
    if (profile === undefined) {
      throw new Error(`Provider profile "${activeProvider}" was not found in providers`);
    }
    if (!profile.type) {
      throw new Error(`Provider profile "${activeProvider}" is missing type`);
    }
    return normalizeProviderConfig(
      {
        name: profile.type,
        model: profile.model,
        apiKey: profile.apiKey,
        apiKeyRef: profile.apiKeyRef,
        baseURL: profile.baseURL,
        timeout: profile.timeout,
        options: profile.options,
      },
      providerDefinitions,
      resolve,
    );
  }

  const provider = settings.provider;
  if (provider?.name) {
    return normalizeProviderConfig(
      {
        name: provider.name,
        model: provider.model,
        apiKey: provider.apiKey,
        apiKeyRef: provider.apiKeyRef,
        baseURL: provider.baseURL,
        timeout: provider.timeout,
        options: provider.options,
      },
      providerDefinitions,
      resolve,
    );
  }

  return undefined;
}
