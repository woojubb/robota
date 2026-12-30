import type { IProviderDefinitionConfig } from '@robota-sdk/agent-core';

type TProviderValues = Pick<
  IProviderDefinitionConfig,
  'apiKey' | 'apiKeyEnv' | 'apiKeyRef' | 'baseURL'
>;

/** Apply the same credential rules to each named profile and to single-provider documents. */
export function mergeProviderProfiles<T extends TProviderValues>(
  base: Record<string, T> | undefined,
  override: Record<string, T> | undefined,
): Record<string, T> {
  const result = { ...base };
  if (override === undefined) return result;
  for (const [name, profile] of Object.entries(override)) {
    result[name] = mergeProviderValues(result[name], profile)!;
  }
  return result;
}

/** Endpoint ownership and credential ownership are coupled at every settings merge boundary. */
export function mergeProviderValues<T extends TProviderValues>(
  base: T | undefined,
  override: T | undefined,
): T | undefined {
  if (base === undefined && override === undefined) return undefined;
  if (
    override?.apiKeyRef !== undefined &&
    (override.apiKey !== undefined || override.apiKeyEnv !== undefined)
  ) {
    throw new Error('Provider settings have conflicting credential origins');
  }
  const result = { ...base, ...override } as T;
  if (override?.apiKeyRef !== undefined) {
    delete result.apiKey;
    delete result.apiKeyEnv;
    return result;
  }
  if (override?.apiKey !== undefined || override?.apiKeyEnv !== undefined) {
    delete result.apiKeyRef;
  }
  const endpointChanged = override?.baseURL !== undefined && override.baseURL !== base?.baseURL;
  if (endpointChanged) {
    if (override?.apiKey !== undefined) delete result.apiKeyEnv;
    else if (override?.apiKeyEnv !== undefined) delete result.apiKey;
    else {
      delete result.apiKey;
      delete result.apiKeyEnv;
      delete result.apiKeyRef;
      // A destination override cannot silently select a definition's other environment account.
      if (base?.apiKeyRef !== undefined) result.apiKey = '';
    }
  }
  return result;
}
