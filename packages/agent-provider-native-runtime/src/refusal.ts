import { ConfigurationError, ProviderError } from '@robota-sdk/agent-core';

/** A refusal names the provider and the one reason; it is raised before or instead of any effect. */
export function refusal(provider: string, reason: string): ProviderError {
  return new ProviderError(reason, provider);
}

/**
 * The same error with the setup as its cause: no turn can run until the setup changes, so a host can
 * tell it from a provider that may take the next turn.
 */
export function causedBySetup(refused: unknown): Error {
  const error = refused instanceof Error ? refused : new Error(String(refused));
  error.cause ??= new ConfigurationError(error.message);
  return error;
}
