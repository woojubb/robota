/**
 * Build the model provider a profile names, from the SDK's built-in provider definitions.
 */
import { join } from 'node:path';
import { OpenAIProvider, usesManagedModelOperations } from '@robota-sdk/agent-provider/openai';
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
  const contextWindow = launchContextWindow(environment['PERSONAL_AGENT_CONTEXT_WINDOW']);
  return {
    type,
    model,
    ...(baseURL && { baseURL }),
    ...(apiKeyEnv && { apiKeyEnv }),
    // A launcher states the window of a model no provider table lists, as a saved profile would.
    ...(contextWindow !== undefined && { options: { models: { [model]: { contextWindow } } } }),
  };
}

function launchContextWindow(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error('PERSONAL_AGENT_CONTEXT_WINDOW must be a positive whole number of tokens');
  }
  return parsed;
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
    ...(profile.options !== undefined && { options: profile.options }),
  });
}

function managedRelaySettings(profile: IProviderProfile, environment: NodeJS.ProcessEnv) {
  const apiKey = profile.apiKeyEnv && environment[profile.apiKeyEnv];
  if (profile.type !== 'openai' || !profile.baseURL || !apiKey) {
    throw new Error(
      'Managed model operations require a launcher-supplied OpenAI relay URL and credential',
    );
  }
  const url = new URL(profile.baseURL);
  const loopback =
    url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    (!loopback && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw new Error('Invalid managed model relay URL');
  }
  return { apiKey, baseURL: profile.baseURL, model: profile.model };
}

/** Only the launch environment can select a relay for managed inference. */
export async function createPersonalServingProvider(
  profile: IProviderProfile,
  environment: NodeJS.ProcessEnv,
  stateDir: string,
  standaloneEnvironment = environment,
) {
  if (!usesManagedModelOperations(environment.ROBOTA_MODEL_OPERATIONS))
    return { provider: createProviderFromProfile(profile, standaloneEnvironment) };
  const launched = providerFromLaunchEnvironment(environment);
  if (!launched) throw new Error('Managed model operations require a launcher-supplied provider');
  // eslint-disable-next-line no-restricted-syntax -- Only a managed unit needs this Node-only module; a standalone start must not load it.
  const { createManagedOpenAIProvider } = await import('@robota-sdk/agent-provider/openai/node');
  const provider = createManagedOpenAIProvider({
    ...managedRelaySettings(launched, environment),
    stateDir: join(stateDir, 'model-operations'),
    credentialGeneration: environment.ROBOTA_MODEL_CREDENTIAL_GENERATION,
  });
  return { provider, close: () => provider.closeJournal() };
}

/** The operator probe uses its single-use authorization and never enters a conversation ledger. */
export async function createProviderForProbe(
  profile: IProviderProfile,
  environment: NodeJS.ProcessEnv,
) {
  if (!usesManagedModelOperations(environment.ROBOTA_MODEL_OPERATIONS))
    return createProviderFromProfile(profile, environment);
  const { apiKey, baseURL, model } = managedRelaySettings(profile, environment);
  // eslint-disable-next-line no-restricted-syntax -- Only the managed probe needs the client library; a standalone start must not load it.
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({
    apiKey,
    baseURL,
    maxRetries: 0,
    fetchOptions: { redirect: 'error' },
  });
  return new OpenAIProvider({
    client,
    baseURL,
    defaultModel: model,
    apiSurface: 'chat-completions',
  });
}
