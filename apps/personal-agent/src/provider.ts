/**
 * Build the model provider a profile names, from the SDK's built-in provider definitions.
 */
import { findProviderDefinition, formatSupportedProviderTypes } from '@robota-sdk/agent-core';
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';

import type { IAIProvider } from '@robota-sdk/agent-core';
import type { IProviderProfile } from './config.js';

/** A container launcher supplies this profile and remains its authority across restarts. */
export function providerFromLaunchEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): IProviderProfile | undefined {
  const type = environment['PERSONAL_AGENT_PROVIDER'];
  if (type === undefined || type === '') return undefined;
  const model = environment['PERSONAL_AGENT_MODEL'];
  if (model === undefined || model.trim() === '') {
    throw new Error('PERSONAL_AGENT_MODEL is required with PERSONAL_AGENT_PROVIDER');
  }
  const baseURL = environment['PERSONAL_AGENT_BASE_URL'];
  const apiKeyEnv = environment['PERSONAL_AGENT_API_KEY_ENV'];
  return {
    type,
    model,
    ...(baseURL && { baseURL }),
    ...(apiKeyEnv && { apiKeyEnv }),
  };
}

export function createProviderFromProfile(
  profile: IProviderProfile,
  environment: Readonly<Record<string, string | undefined>>,
): IAIProvider {
  const definitions = createDefaultProviderDefinitions();
  const definition = findProviderDefinition(definitions, profile.type);
  if (definition === undefined) {
    throw new Error(
      `Unknown provider type "${profile.type}". Supported: ${formatSupportedProviderTypes(definitions)}`,
    );
  }
  const apiKey = profile.apiKeyEnv === undefined ? undefined : environment[profile.apiKeyEnv];
  if (profile.apiKeyEnv !== undefined && (apiKey === undefined || apiKey === '')) {
    throw new Error(`The provider key variable ${profile.apiKeyEnv} is not set`);
  }
  return definition.createProvider({
    name: profile.type,
    model: profile.model,
    ...(apiKey !== undefined && { apiKey }),
    ...(profile.baseURL !== undefined && { baseURL: profile.baseURL }),
  });
}
