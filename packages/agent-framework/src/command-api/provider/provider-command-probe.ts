import {
  findProviderDefinition,
  getIncompatibleCredentialMessage,
  getProviderCredentialRequirement,
  resolveEnvReference,
  normalizeProviderConfig,
} from '@robota-sdk/agent-core';

import { resolveProviderEnvironment } from './provider-environment.js';
import { validateProviderProfile, type IProviderProfileSettings } from './provider-settings.js';

import type { ICommandResult } from '../command-result.js';
import type { IProviderCommandModuleOptions } from './provider-command-types.js';
import type { IProviderProbeResult, IProviderProfileConfig } from '@robota-sdk/agent-core';

export async function testProviderProfileCommand(
  currentProvider: string | undefined,
  providers: Record<string, IProviderProfileSettings> | undefined,
  profileArg: string | undefined,
  options: IProviderCommandModuleOptions,
): Promise<ICommandResult> {
  const profileName = profileArg ?? currentProvider;
  if (!profileName) {
    return { message: 'No provider profile selected.', success: false };
  }
  const profile = providers?.[profileName];
  if (!profile) {
    return { message: `Provider profile "${profileName}" was not found.`, success: false };
  }
  const definition = profile.type
    ? findProviderDefinition(options.providerDefinitions, profile.type)
    : undefined;
  const requirement = getProviderCredentialRequirement(definition);
  try {
    validateProviderProfile(profileName, profile, {
      providerDefinitions: options.providerDefinitions,
      ...(options.env === undefined ? {} : { env: options.env }),
    });
  } catch (error) {
    if (error instanceof Error && error.message === requirement?.incompatible?.message) {
      return { message: error.message, success: false };
    }
    const referenceHint =
      profile.apiKey !== undefined && /^\$ENV:[A-Za-z_][A-Za-z0-9_]*$/u.test(profile.apiKey)
        ? ` Check ${profile.apiKey} in the host environment.`
        : '';
    return {
      message: `${error instanceof Error ? error.message : String(error)}.${referenceHint} Run /provider edit ${profileName} to correct the profile.`,
      success: false,
    };
  }
  const probe = definition?.probeProfile ?? probeProviderProfile;
  const resolveEnvironment = resolveProviderEnvironment(options.env);
  const apiKey =
    profile.apiKey === undefined
      ? undefined
      : resolveEnvReference(profile.apiKey, resolveEnvironment);
  let resolvedProfile = { ...profile, ...(apiKey === undefined ? {} : { apiKey }) };
  let credentialSource: string | undefined;
  if (profile.apiKeyRef !== undefined) {
    if (options.resolveCredential === undefined)
      return {
        message: `Provider "${profileName}" requires host credential resolution. Run /provider reconnect ${profileName}.`,
        success: false,
      };
    try {
      const resolved = await options.resolveCredential(
        normalizeProviderConfig(
          {
            name: profile.type!,
            model: profile.model,
            apiKeyRef: profile.apiKeyRef,
            baseURL: profile.baseURL,
          },
          options.providerDefinitions,
          resolveEnvironment,
        ),
      );
      resolvedProfile = { ...profile, apiKey: resolved.apiKey };
      credentialSource = resolved.apiKeyEnv ?? resolved.sourceEnvVar;
    } catch {
      return {
        message: `Provider "${profileName}" credential could not be read. Run /provider reconnect ${profileName}.`,
        success: false,
      };
    }
  }
  const mismatch = getIncompatibleCredentialMessage(
    requirement,
    resolvedProfile.apiKey,
    credentialSource,
  );
  if (mismatch !== undefined) return { message: mismatch, success: false };
  const result = await probe(resolvedProfile);
  return {
    message: result.ok
      ? `Provider "${profileName}" test passed: ${result.message}`
      : `Provider "${profileName}" test failed: ${result.message}; manual configuration can continue. Run /provider edit ${profileName} to check the URL, model and API key.`,
    success: true,
    data: { providerTest: { profile: profileName } },
  };
}

export async function probeProviderProfile(
  profile: IProviderProfileConfig,
): Promise<IProviderProbeResult> {
  void profile;
  return { ok: true, message: 'Profile fields are valid; no endpoint probe configured.' };
}
