import { ProviderError } from '@robota-sdk/agent-core';

/** A refusal names the provider and the one reason; it is raised before or instead of any effect. */
export function refusal(provider: string, reason: string): ProviderError {
  return new ProviderError(reason, provider);
}
