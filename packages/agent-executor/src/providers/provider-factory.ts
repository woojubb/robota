import {
  resolveEnvReference,
  normalizeProviderConfig,
  createProviderFromConfig,
} from '@robota-sdk/agent-core';

import type { ISerializableProviderProfile } from '../background-tasks/types.js';
import type { IAIProvider, IProviderDefinition, TEnvResolver } from '@robota-sdk/agent-core';

/*
 * `normalizeProviderConfig` and `createProviderFromConfig` are NOT re-exported.
 *
 * They live in `agent-core`. A re-export here would give one function two owners: a package could
 * import it from here while another imports it from `agent-core`, and both would compile.
 *
 * They are imported above because this file's own helpers call them. That is a use, not a surface.
 */

/**
 * Profile-based helpers stay in `agent-executor`: they depend on the executor-owned
 * {@link ISerializableProviderProfile} type.
 *
 * BOTH branches go through the injected resolver, and neither reads the ambient environment:
 * `scripts/harness/check-platform-neutral.mjs` refuses `process` in this module. The resolver is a
 * required argument for the same reason: a platform-neutral library has no host environment to
 * default to, so the composition root passes one (`processEnvResolver` on Node).
 */
export function resolveProfileApiKey(
  profile: ISerializableProviderProfile,
  resolve: TEnvResolver,
): string | undefined {
  if (profile.apiKeyRef !== undefined) {
    throw new Error(`Provider ${profile.type} requires resolution by its credential-owning host`);
  }
  if (profile.apiKey !== undefined) {
    return resolveEnvReference(profile.apiKey, resolve);
  }
  if (profile.apiKeyEnv !== undefined) {
    return resolve(profile.apiKeyEnv);
  }
  return undefined;
}

export function createProviderFromProfile(
  profile: ISerializableProviderProfile,
  modelOverride: string | undefined,
  providerDefinitions: readonly IProviderDefinition[],
  resolve: TEnvResolver,
): IAIProvider {
  return createProviderFromConfig(
    normalizeProviderConfig(
      {
        name: profile.type,
        model: modelOverride ?? profile.model,
        apiKey: resolveProfileApiKey(profile, resolve),
        baseURL: profile.baseURL,
        timeout: profile.timeout,
        options: profile.options,
      },
      providerDefinitions,
      resolve,
    ),
    providerDefinitions,
  );
}

/**
 * Build a provider from a profile another process resolved, taking it EXACTLY as given.
 *
 * The profile already carries the sender's effective connection: its base URL and options with the
 * definition's defaults applied. Filling a gap here from this process's own definition defaults
 * would let the two processes disagree about where the credential goes, and a credential reference
 * that resolves to nothing would silently be replaced by a different default credential. So nothing
 * is filled in, and an empty reference is refused.
 */
export function createProviderFromExactProfile(
  profile: ISerializableProviderProfile,
  modelOverride: string | undefined,
  providerDefinitions: readonly IProviderDefinition[],
  resolve: TEnvResolver,
): IAIProvider {
  const namesCredential = profile.apiKey !== undefined || profile.apiKeyEnv !== undefined;
  const apiKey = resolveProfileApiKey(profile, resolve);
  if (namesCredential && (apiKey === undefined || apiKey === '')) {
    throw new Error(
      `The ${profile.type} provider's credential reference resolved to nothing in this process.`,
    );
  }
  return createProviderFromConfig(
    {
      name: profile.type,
      model: modelOverride ?? profile.model,
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(profile.baseURL !== undefined ? { baseURL: profile.baseURL } : {}),
      ...(profile.timeout !== undefined ? { timeout: profile.timeout } : {}),
      ...(profile.options !== undefined ? { options: profile.options } : {}),
    },
    providerDefinitions,
  );
}
