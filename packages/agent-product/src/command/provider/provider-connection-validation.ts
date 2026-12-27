import {
  ENV_REFERENCE_PREFIX,
  findProviderDefinition,
  getIncompatibleCredentialMessage,
  getProviderCredentialRequirement,
  normalizeProviderConfig,
} from '@robota-sdk/agent-core';
import {
  buildProviderSetupPatch,
  resolveProviderEnvironment,
  validateProviderProfile,
} from '@robota-sdk/agent-framework';

import type {
  IProviderCommandModuleOptions,
  IProviderProfileSettings,
  IProviderSetupInput,
  IProviderSetupPatch,
} from '@robota-sdk/agent-framework';

/** Only the definition's fixed recovery text is safe to display from a credential failure. */
export function buildProviderCommandPatch(
  input: IProviderSetupInput,
  options: IProviderCommandModuleOptions,
): IProviderSetupPatch | { success: false; message: string } {
  try {
    return buildProviderSetupPatch(input, options);
  } catch (error) {
    // A failed host persistence callback must reject so the host can roll back its stored key.
    if (input.apiKeyRef !== undefined) throw error;
    const definition = findProviderDefinition(options.providerDefinitions, input.type);
    const message = getProviderCredentialRequirement(definition)?.incompatible?.message;
    if (message && error instanceof Error && error.message === message) {
      return { success: false, message };
    }
    throw error;
  }
}

/** A settings change must not commit a connection its host can no longer resolve. */
export async function validateProviderConnection(
  profileName: string,
  profile: IProviderProfileSettings,
  options: IProviderCommandModuleOptions,
): Promise<void> {
  const definition =
    profile.type === undefined
      ? undefined
      : findProviderDefinition(options.providerDefinitions, profile.type);
  if (options.missingEnvironmentCredentialHint !== undefined && profile.apiKeyRef === undefined) {
    const reference = profile.apiKey ?? definition?.defaults?.apiKey;
    if (reference?.startsWith(ENV_REFERENCE_PREFIX) === true) {
      const name = reference.slice(ENV_REFERENCE_PREFIX.length).trim();
      const mismatch = getIncompatibleCredentialMessage(
        getProviderCredentialRequirement(definition),
        undefined,
        name,
      );
      if (mismatch !== undefined) throw new Error(mismatch);
      if (name !== '' && !resolveProviderEnvironment(options.env)(name)?.trim()) {
        throw new Error(options.missingEnvironmentCredentialHint(profileName, name));
      }
    }
  }
  validateProviderProfile(profileName, profile, {
    providerDefinitions: options.providerDefinitions,
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  if (profile.apiKeyRef === undefined) return;
  let mismatch: string | undefined;
  try {
    if (options.resolveCredential === undefined)
      throw new Error('Host credential resolution unavailable.');
    const resolved = await options.resolveCredential(
      normalizeProviderConfig(
        {
          name: profile.type!,
          model: profile.model,
          apiKeyRef: profile.apiKeyRef,
          baseURL: profile.baseURL,
        },
        options.providerDefinitions,
        // A saved connection names a host credential, not an environment variable, so the
        // normalizer never consults this resolver; it reads the host's snapshot all the same.
        resolveProviderEnvironment(options.env),
      ),
    );
    if (!resolved.apiKey?.trim()) throw new Error('Host credential unavailable.');
    mismatch = getIncompatibleCredentialMessage(
      getProviderCredentialRequirement(definition),
      resolved.apiKey,
      resolved.apiKeyEnv ?? resolved.sourceEnvVar,
    );
  } catch {
    throw new Error(`Saved connection unavailable. Run /provider reconnect ${profileName}.`);
  }
  if (mismatch !== undefined) throw new Error(mismatch);
}
