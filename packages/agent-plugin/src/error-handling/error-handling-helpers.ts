/**
 * Error Handling Plugin - Validation and strategy handler helpers.
 *
 * @internal
 */

import { ConfigurationError, LONGEST_TIMER_MS, requireTimerLimit } from '@robota-sdk/agent-core';

import type { IErrorHandlingPluginOptions } from './types';

/** Validate ErrorHandlingPlugin constructor options. @internal */
export function validateErrorHandlingOptions(options: IErrorHandlingPluginOptions): void {
  if (!options.strategy) {
    throw new ConfigurationError('Error handling strategy is required');
  }

  if (!['simple', 'circuit-breaker', 'exponential-backoff', 'silent'].includes(options.strategy)) {
    throw new ConfigurationError('Invalid error handling strategy', {
      validStrategies: ['simple', 'circuit-breaker', 'exponential-backoff', 'silent'],
      provided: options.strategy,
    });
  }

  if (options.maxRetries !== undefined && options.maxRetries < 0) {
    throw new ConfigurationError('Max retries must be non-negative');
  }

  if (options.retryDelay !== undefined) requireTimerLimit('retryDelay', options.retryDelay);
}

/**
 * Resolve retry delay based on strategy and attempt number. A delay stops doubling at the longest a
 * timer holds: a longer one would retry at once. @internal
 */
export function resolveRetryDelay(strategy: string, baseDelay: number, attempt: number): number {
  if (strategy !== 'exponential-backoff') return baseDelay;
  return Math.min(baseDelay * Math.pow(2, attempt - 1), LONGEST_TIMER_MS);
}

/** Resolve true if the circuit breaker timeout has not yet elapsed. @internal */
export function isCircuitBreakerStillOpen(
  circuitBreakerOpen: boolean,
  lastFailureTime: number,
  circuitBreakerTimeout: number,
): { open: boolean; shouldReset: boolean } {
  if (!circuitBreakerOpen) return { open: false, shouldReset: false };
  const timeoutPassed = Date.now() - lastFailureTime > circuitBreakerTimeout;
  if (timeoutPassed) return { open: false, shouldReset: true };
  return { open: true, shouldReset: false };
}

/** Sleep for a given number of milliseconds. @internal */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
