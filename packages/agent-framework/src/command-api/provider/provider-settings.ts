import {
  credentialMustBeReference,
  findProviderDefinition,
  formatSupportedProviderTypes,
  getProviderCredentialRequirement,
} from '@robota-sdk/agent-core';
import {
  formatEnvReference,
  hasUsableSecretReference,
  isEnvReference,
  resolveEnvReference,
} from '@robota-sdk/agent-core';

import { isApiKeyPlaintext } from '../org-policy/org-policy-format.js';
import { resolveProviderEnvironment } from './provider-environment.js';

import type { TProviderEnvironment } from './provider-environment.js';
import type {
  TProviderDefinition,
  IProviderCredentialRequirement,
  IProviderProfileConfig,
  TProviderCredentialField,
  TUniversalValue,
  TProviderCredentialReference,
} from '@robota-sdk/agent-core';

export interface IProviderProfileSettings extends IProviderProfileConfig {
  [key: string]: TUniversalValue;
}

export interface ILegacyProviderSettings {
  [key: string]: TUniversalValue;
  name?: string;
  model?: string;
  apiKey?: string;
  apiKeyRef?: TProviderCredentialReference;
  baseURL?: string;
  timeout?: number;
  options?: Record<string, TUniversalValue>;
}

export type TProviderSettingsDocument = Record<string, TUniversalValue> & {
  currentProvider?: string;
  providers?: Record<string, IProviderProfileSettings>;
  provider?: ILegacyProviderSettings;
};

export interface IProviderSetupInput {
  profile: string;
  type: string;
  model?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  apiKeyRef?: TProviderCredentialReference;
  baseURL?: string;
  timeout?: number;
  setCurrent?: boolean;
}

export interface IProviderSetupPatch {
  currentProvider?: string;
  providers: Record<string, IProviderProfileSettings>;
}

export interface IProviderSettingsBuildOptions {
  providerDefinitions?: readonly TProviderDefinition[];
  /**
   * What configure-time checks read `$ENV:` references against. Absent, every reference reads as
   * unset and the profile fails its credential check.
   */
  env?: TProviderEnvironment;
}

export function upsertProviderProfile(
  settings: TProviderSettingsDocument,
  profileName: string,
  profile: IProviderProfileSettings,
): TProviderSettingsDocument {
  return {
    ...settings,
    providers: {
      ...(settings.providers ?? {}),
      [profileName]: profile,
    },
  };
}

export function setCurrentProvider(
  settings: TProviderSettingsDocument,
  profileName: string,
): TProviderSettingsDocument {
  if (!settings.providers?.[profileName]) {
    throw new Error(`Provider profile "${profileName}" was not found`);
  }
  return {
    ...settings,
    currentProvider: profileName,
  };
}

export function deleteProviderProfile(
  settings: TProviderSettingsDocument,
  profileName: string,
  options: { replacementCurrentProvider?: string } = {},
): TProviderSettingsDocument {
  if (!settings.providers?.[profileName]) {
    throw new Error(`Provider profile "${profileName}" was not found`);
  }
  const providers = { ...settings.providers };
  delete providers[profileName];
  if (
    options.replacementCurrentProvider !== undefined &&
    providers[options.replacementCurrentProvider] === undefined
  ) {
    throw new Error(`Provider profile "${options.replacementCurrentProvider}" was not found`);
  }
  const next: TProviderSettingsDocument = {
    ...settings,
    providers,
  };
  if (settings.currentProvider !== profileName) {
    return next;
  }
  if (options.replacementCurrentProvider !== undefined) {
    return {
      ...next,
      currentProvider: options.replacementCurrentProvider,
    };
  }
  const withoutCurrentProvider = { ...next };
  delete withoutCurrentProvider.currentProvider;
  return withoutCurrentProvider;
}

export function validateProviderProfile(
  profileName: string,
  profile: IProviderProfileSettings,
  options: IProviderSettingsBuildOptions = {},
): void {
  if (profile.apiKeyRef !== undefined && profile.apiKey !== undefined) {
    throw new Error(`Provider profile "${profileName}" has conflicting credential origins`);
  }
  if (
    profile.apiKeyRef !== undefined &&
    (!profile.apiKeyRef.service?.trim() || !profile.apiKeyRef.account?.trim())
  ) {
    throw new Error(`Provider profile "${profileName}" has an invalid host credential reference`);
  }
  if (!profile.type) {
    throw new Error(`Provider profile "${profileName}" is missing type`);
  }
  // Causal order — an unknown provider must be diagnosed as unknown,
  // not as a missing field that its (nonexistent) defaults failed to fill.
  const definitions = options.providerDefinitions ?? [];
  const definition = findProviderDefinition(definitions, profile.type);
  if (definition === undefined && definitions.length > 0) {
    throw new Error(
      `Unknown provider "${profile.type}". Supported providers: ${formatSupportedProviderTypes(definitions)}`,
    );
  }
  if (!profile.model) {
    throw new Error(`Provider profile "${profileName}" is missing model`);
  }
  assertCredentialHeldAsReference(profile.type, profile.apiKey, definitions);
  if (
    definition?.requiresApiKey === false &&
    profile.apiKey !== undefined &&
    isEnvReference(profile.apiKey) &&
    !resolveEnvReference(profile.apiKey, resolveProviderEnvironment(options.env))
  ) {
    throw new Error(
      `Provider profile "${profileName}" is missing apiKey: its configured environment reference is unset or invalid`,
    );
  }
  const credentialRequirement = getProviderCredentialRequirement(definition);
  if (
    profile.apiKeyRef === undefined &&
    credentialRequirement !== undefined &&
    !hasUsableRequiredProviderCredential(
      profile,
      definition?.defaults,
      credentialRequirement,
      options.env,
    )
  ) {
    throw new Error(
      `Provider profile "${profileName}" is missing ${formatCredentialRequirement(credentialRequirement)}`,
    );
  }
}

export function buildProviderSetupPatch(
  input: IProviderSetupInput,
  options: IProviderSettingsBuildOptions = {},
): IProviderSetupPatch {
  const profile = buildProviderProfile(input, options);
  validateProviderProfile(input.profile, profile, options);
  return {
    ...(input.setCurrent && { currentProvider: input.profile }),
    providers: {
      [input.profile]: profile,
    },
  };
}

export function buildProviderProfile(
  input: IProviderSetupInput,
  options: IProviderSettingsBuildOptions = {},
): IProviderProfileSettings {
  if (
    input.apiKeyRef !== undefined &&
    (input.apiKey !== undefined || input.apiKeyEnv !== undefined)
  ) {
    throw new Error('Provider setup has conflicting credential origins');
  }
  const defaults = getProviderDefaults(input.type, options.providerDefinitions ?? []);
  if (input.apiKeyEnv === undefined) {
    assertCredentialHeldAsReference(input.type, input.apiKey, options.providerDefinitions ?? []);
  }
  if (input.apiKey !== undefined && input.apiKeyEnv === undefined) {
    // eslint-disable-next-line no-console -- security warning surfaced to CLI user at setup time; no logger injected in this pure-function context
    console.warn(
      'API key stored as plain text in settings. Use --api-key-env for better security.',
    ); // allow-console: security warning at setup time
  }
  if (input.apiKeyEnv !== undefined) {
    // The referenced variable must exist when configuring — failing at
    // first run with a generic missing-apiKey message diagnoses the wrong cause.
    const envValue = resolveProviderEnvironment(options.env)(input.apiKeyEnv);
    if (envValue === undefined || envValue.length === 0) {
      throw new Error(
        `Environment variable ${input.apiKeyEnv} is not set — set it before configuring ` +
          `(the profile will reference $ENV:${input.apiKeyEnv})`,
      );
    }
  }
  const apiKey =
    input.apiKeyEnv !== undefined
      ? formatEnvReference(input.apiKeyEnv)
      : input.apiKeyRef === undefined
        ? (input.apiKey ?? defaults.apiKey)
        : undefined;
  const baseURL = input.baseURL ?? defaults.baseURL;

  return {
    type: input.type,
    model: input.model ?? defaults.model,
    ...(isNonEmptyString(apiKey) && { apiKey }),
    ...(input.apiKeyRef !== undefined && { apiKeyRef: input.apiKeyRef }),
    ...(baseURL !== undefined && { baseURL }),
    ...(input.timeout !== undefined && { timeout: input.timeout }),
  };
}

export function mergeProviderPatch(
  settings: TProviderSettingsDocument,
  patch: IProviderSetupPatch,
): TProviderSettingsDocument {
  const [profileName, profile] = Object.entries(patch.providers)[0] ?? [];
  if (!profileName || !profile) {
    return settings;
  }
  const withProfile = upsertProviderProfile(settings, profileName, profile);
  return patch.currentProvider
    ? setCurrentProvider(withProfile, patch.currentProvider)
    : withProfile;
}

/** A profile for a definition that holds its credential by reference never carries the secret text. */
function assertCredentialHeldAsReference(
  type: string,
  apiKey: string | undefined,
  providerDefinitions: readonly TProviderDefinition[],
): void {
  if (
    isApiKeyPlaintext(apiKey) &&
    credentialMustBeReference(findProviderDefinition(providerDefinitions, type))
  ) {
    throw new Error(
      `Provider ${type} requires a credential reference ($ENV:VARIABLE_NAME or a host credential reference), not the secret itself`,
    );
  }
}

function getProviderDefaults(
  type: string,
  providerDefinitions: readonly TProviderDefinition[],
): { model?: string; apiKey?: string; baseURL?: string } {
  return findProviderDefinition(providerDefinitions, type)?.defaults ?? {};
}

function hasUsableRequiredProviderCredential(
  profile: IProviderProfileSettings,
  defaults: TProviderDefinition['defaults'],
  requirement: IProviderCredentialRequirement,
  env: TProviderEnvironment | undefined,
): boolean {
  const resolve = resolveProviderEnvironment(env);
  return requirement.anyOf.some((field) =>
    hasUsableSecretReference(resolveProviderCredentialValue(field, profile, defaults), resolve),
  );
}

function resolveProviderCredentialValue(
  field: TProviderCredentialField,
  profile: IProviderProfileSettings,
  defaults: TProviderDefinition['defaults'],
): string | undefined {
  return profile[field] ?? defaults?.[field];
}

function formatCredentialRequirement(requirement: IProviderCredentialRequirement): string {
  return requirement.anyOf.join(' or ');
}

function isNonEmptyString(value: string | undefined): value is string {
  return value !== undefined && value.length > 0;
}
