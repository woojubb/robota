import { ManagedRunUnavailableError } from '@robota-sdk/agent-core';

/** A refusal names the provider and the one reason; it is raised before or instead of any effect. */
export function refusal(provider: string, reason: string): ManagedRunUnavailableError {
  return new ManagedRunUnavailableError(provider, reason);
}
