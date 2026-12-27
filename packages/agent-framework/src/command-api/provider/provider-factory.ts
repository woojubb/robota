import {
  ENV_REFERENCE_PREFIX,
  createProviderFromConfig,
  getProviderCredentialRequirement,
  isEnvReference,
} from '@robota-sdk/agent-core';

import { resolveProviderEnvironment } from './provider-environment.js';
import { readMergedProviderSettingsFromSources, resolveActiveProvider } from './provider-merge.js';

import { resolveCheckedApiKey } from './provider-settings.js';

import type { TProviderEnvironment } from './provider-environment.js';
import type { TProviderSettingsDocument } from './provider-settings.js';
import type { TSettingsSource } from '../../config/settings-source.js';
import type {
  IAIProvider,
  IProviderDefinition,
  TExecutionProvider,
  IProviderDefinitionConfig,
  TProviderDefinition,
} from '@robota-sdk/agent-core';

export interface IReadProviderSettingsOptions<P extends TExecutionProvider = IAIProvider> {
  providerOverride?: string;
  providerDefinitions?: readonly IProviderDefinition<P>[];
  /**
   * What `$ENV:` references and the env-default synthesis read against. Absent, every reference reads
   * as unset: no env-default provider is found and a profile's environment credential comes up empty.
   */
  env?: TProviderEnvironment;
}

/**
 * Missing or unusable provider configuration at session start.
 * Typed so callers can map it to a distinct exit code without message matching.
 */
export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderConfigError';
  }
}

export function readMergedProviderSettings(
  sources: readonly TSettingsSource[],
): TProviderSettingsDocument {
  return readMergedProviderSettingsFromSources(sources);
}

/**
 * Zero-config fallback: synthesize an in-memory provider config from the first
 * definition (in order) whose defaults are complete — `$ENV:` apiKey reference with the
 * referenced variable set, plus a default model. Settings profiles always win; nothing
 * is persisted. Returns undefined when no definition qualifies.
 */
export function resolveEnvDefaultProvider(
  providerDefinitions: readonly TProviderDefinition[],
  env?: TProviderEnvironment,
): IProviderDefinitionConfig | undefined {
  const resolve = resolveProviderEnvironment(env);
  for (const definition of providerDefinitions) {
    const defaults = definition.defaults;
    if (defaults?.apiKey === undefined || defaults.model === undefined) continue;
    if (!isEnvReference(defaults.apiKey)) continue;
    const envName = defaults.apiKey.slice(ENV_REFERENCE_PREFIX.length).trim();
    if (envName.length === 0) continue;
    const result = resolveCheckedApiKey(
      defaults.apiKey,
      getProviderCredentialRequirement(definition),
      resolve,
    );
    if (result === 'missing') continue;
    if ('message' in result) throw new ProviderConfigError(result.message);
    // The key is resolved here (profile-path parity: resolveActiveProvider also returns
    // resolved keys via normalizeProviderConfig); the env var NAME travels separately in
    // sourceEnvVar so notices never need the value.
    return {
      name: definition.type,
      model: defaults.model,
      apiKey: result.apiKey,
      ...(defaults.baseURL !== undefined && { baseURL: defaults.baseURL }),
      ...(defaults.timeout !== undefined && { timeout: defaults.timeout }),
      ...(defaults.options !== undefined && { options: defaults.options }),
      source: 'env-default',
      sourceEnvVar: envName,
      apiKeyEnv: envName,
    };
  }
  return undefined;
}

export function readProviderSettings(
  sources: readonly TSettingsSource[],
  options: IReadProviderSettingsOptions<TExecutionProvider> = {},
): IProviderDefinitionConfig {
  const merged = readMergedProviderSettings(sources);
  const providerConfig = resolveActiveProvider(
    merged,
    options.providerOverride,
    options.providerDefinitions ?? [],
    options.env,
  );
  if (providerConfig !== undefined) {
    return providerConfig;
  }

  const envDefault = resolveEnvDefaultProvider(options.providerDefinitions ?? [], options.env);
  if (envDefault !== undefined) {
    return envDefault;
  }

  throw new ProviderConfigError(
    'No provider configuration found. Configure a provider before starting a session.',
  );
}

export function createProviderFromSettings<D extends TProviderDefinition = IProviderDefinition>(
  sources: readonly TSettingsSource[],
  modelOverride?: string,
  options: Omit<IReadProviderSettingsOptions<TExecutionProvider>, 'providerDefinitions'> & {
    providerDefinitions?: readonly D[];
  } = {},
): ReturnType<D['createProvider']> {
  const providerDefinitions = options.providerDefinitions ?? [];
  const settings = readProviderSettings(sources, { ...options, providerDefinitions });
  const model = modelOverride ?? settings.model;

  return createProviderFromConfig({ ...settings, model }, providerDefinitions);
}
