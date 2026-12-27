import { isManagedRunProvider } from '../interfaces/managed-provider.js';
import {
  findProviderDefinition,
  formatSupportedProviderTypes,
  getIncompatibleCredentialMessage,
  getProviderCredentialRequirement,
} from '../interfaces/provider-definition.js';
import { ENV_REFERENCE_PREFIX, isEnvReference, resolveEnvReference } from '../utils/env-ref.js';
import type { TEnvResolver } from '../utils/env-resolver.js';
import { readProviderTimeout } from './provider-timeout.js';

import type {
  TProviderDefinition,
  IProviderDefinitionConfig,
  IProviderCredentialRequirement,
  TProviderCredentialField,
  TProviderCredentialReference,
} from '../interfaces/provider-definition.js';
import type { TUniversalValue } from '../interfaces/types.js';

/**
 * Normalize loose provider settings into a fully-resolved {@link IProviderDefinitionConfig}.
 *
 * The default model comes from the provider definition's `defaults.model` (the single SSOT for a
 * provider's default model — never a second field); `apiKey` `$ENV:` references are resolved here via
 * {@link resolveEnvReference}. This resolver lives in `agent-core` (it imports only `agent-core` symbols)
 * so any consumer — including the `dag-node-llm-text` leaf, which depends on `agent-core` alone — reuses
 * the one credential-resolution path instead of re-reading `process.env`.
 *
 * The environment is INJECTED as `resolve`. This function is deterministic from its arguments
 * and that resolver; it never reads `process.env` itself. A composition root with a host passes
 * `processEnvResolver` from `@robota-sdk/agent-core/node`.
 */
export function normalizeProviderConfig(
  settings: {
    name: string;
    model?: string;
    apiKey?: string;
    apiKeyRef?: TProviderCredentialReference;
    baseURL?: string;
    timeout?: number;
    options?: Record<string, TUniversalValue>;
  },
  providerDefinitions: readonly TProviderDefinition[],
  resolve: TEnvResolver,
): IProviderDefinitionConfig {
  const definition = findProviderDefinition(providerDefinitions, settings.name);
  const defaults = definition?.defaults ?? {};
  const model = settings.model ?? defaults.model;
  if (!model) {
    throw new Error(`Provider ${settings.name} requires model`);
  }
  if (settings.apiKeyRef !== undefined && settings.apiKey !== undefined) {
    throw new Error(`Provider ${settings.name} has conflicting credential origins`);
  }
  if (
    settings.apiKeyRef !== undefined &&
    (!settings.apiKeyRef.service?.trim() || !settings.apiKeyRef.account?.trim())
  ) {
    throw new Error(`Provider ${settings.name} has an invalid host credential reference`);
  }
  const apiKeyReference =
    settings.apiKeyRef === undefined ? (settings.apiKey ?? defaults.apiKey) : undefined;
  const apiKeyEnv =
    apiKeyReference !== undefined && isEnvReference(apiKeyReference)
      ? apiKeyReference.slice(ENV_REFERENCE_PREFIX.length).trim()
      : undefined;
  if (apiKeyEnv === '') {
    throw new Error(
      `Provider ${settings.name} has an invalid API key environment reference; use $ENV:VARIABLE_NAME`,
    );
  }
  if (apiKeyEnv) {
    const mismatch = getIncompatibleCredentialMessage(
      getProviderCredentialRequirement(definition),
      undefined,
      apiKeyEnv,
    );
    if (mismatch !== undefined) throw new Error(mismatch);
  }
  const options = settings.options ?? defaults.options;
  return {
    name: settings.name,
    model,
    apiKey:
      apiKeyReference !== undefined ? resolveEnvReference(apiKeyReference, resolve) : undefined,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(settings.apiKeyRef !== undefined ? { apiKeyRef: settings.apiKeyRef } : {}),
    baseURL: settings.baseURL ?? defaults.baseURL,
    timeout: settings.timeout,
    ...(options !== undefined && { options }),
  };
}

/**
 * Construct a provider from a resolved config against the injected provider-definition
 * registry, enforcing the definition's credential requirement. Throws a typed error naming the supported
 * provider types when the requested provider is not in the registry.
 */
export function createProviderFromConfig<D extends TProviderDefinition>(
  settings: IProviderDefinitionConfig,
  providerDefinitions: readonly D[],
): ReturnType<D['createProvider']> {
  if (settings.apiKeyRef !== undefined && !settings.apiKey) {
    throw new Error(
      `Provider ${settings.name} requires host credential resolution before construction`,
    );
  }
  const definition = findProviderDefinition(providerDefinitions, settings.name);
  if (definition === undefined) {
    throw new Error(
      `Unknown provider: ${settings.name}. Currently supported: ${formatSupportedProviderTypes(providerDefinitions)}`,
    );
  }
  const credentialRequirement = getProviderCredentialRequirement(definition);
  if (
    credentialRequirement !== undefined &&
    !hasRequiredProviderCredential(settings, credentialRequirement)
  ) {
    throw new Error(
      `Provider ${settings.name} requires ${formatCredentialRequirement(credentialRequirement)}`,
    );
  }
  if (
    credentialRequirement?.held === 'reference' &&
    settings.apiKey !== undefined &&
    settings.apiKeyEnv === undefined &&
    settings.apiKeyRef === undefined
  ) {
    throw new Error(
      `Provider ${settings.name} requires a credential reference; use $ENV:VARIABLE_NAME or a host credential reference, not the secret itself`,
    );
  }
  const mismatch = getIncompatibleCredentialMessage(
    credentialRequirement,
    settings.apiKey,
    settings.apiKeyEnv ?? settings.sourceEnvVar,
  );
  if (mismatch !== undefined) throw new Error(mismatch);
  const provider = definition.createProvider(withReadTimeout(settings));
  const declaredKind = definition.executionKind ?? 'model-step';
  const builtKind = isManagedRunProvider(provider) ? 'managed-run' : 'model-step';
  if (declaredKind !== builtKind) {
    throw new Error(
      `Provider definition ${definition.type} declares execution kind ${declaredKind} but built a ${builtKind} provider`,
    );
  }
  return provider as ReturnType<D['createProvider']>;
}

/**
 * The settings a definition builds from, their `timeout` read as the idle bound of a call reads it. A
 * provider hands the number to its client's own timer, which ends a request at once when the number is
 * not positive or longer than a timer holds. A `timeout` that sets no bound is left out, so the client
 * keeps its default, as when the setting is not written.
 */
function withReadTimeout(settings: IProviderDefinitionConfig): IProviderDefinitionConfig {
  const { timeout: written, ...rest } = settings;
  const timeout = readProviderTimeout(written);
  return { ...rest, ...(timeout !== undefined && { timeout }) };
}

/** Whether `settings` satisfies at least one of the credential fields the requirement allows. */
function hasRequiredProviderCredential(
  settings: IProviderDefinitionConfig,
  requirement: IProviderCredentialRequirement,
): boolean {
  return requirement.anyOf.some((field) => hasProviderCredentialValue(settings, field));
}

function hasProviderCredentialValue(
  settings: IProviderDefinitionConfig,
  field: TProviderCredentialField,
): boolean {
  const value = settings[field];
  return value !== undefined && value.length > 0;
}

function formatCredentialRequirement(requirement: IProviderCredentialRequirement): string {
  return requirement.anyOf
    .map((field) => (field === 'apiKey' ? 'apiKey (API key)' : field))
    .join(' or ');
}
