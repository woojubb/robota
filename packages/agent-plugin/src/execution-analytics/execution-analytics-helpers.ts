/**
 * Execution Analytics Plugin - Validation and utility helpers.
 *
 * @internal
 */

import type { IExecutionAnalyticsOptions, IExecutionStats } from './types';

/**
 * Validate and sanitize ExecutionAnalyticsPlugin options in-place.
 * Invalid numeric values are reset to safe defaults. @internal
 */
export function validateExecutionAnalyticsOptions(
  options: IExecutionAnalyticsOptions,
  pluginOptions: { maxEntries: number; performanceThreshold: number },
): void {
  if (options.maxEntries !== undefined && options.maxEntries < 1) {
    pluginOptions.maxEntries = 1000;
  }
  if (options.performanceThreshold !== undefined && options.performanceThreshold < 0) {
    pluginOptions.performanceThreshold = 5000;
  }
}

/** An execution ID: its prefix, when it started, and the count that keeps it unique. @internal */
export function generateExecutionId(prefix: string, startTime: number, counter: number): string {
  return `${prefix}-${startTime}-${counter}`;
}

/**
 * Build an IExecutionStats record for an error event. @internal
 */
export function buildErrorExecutionStats(
  executionId: string,
  executionData: { startTime: number; operation: string },
  error: Error,
  endTime: number,
  trackErrors: boolean,
  context?: { action?: string; tool?: string; attempt?: number },
): IExecutionStats {
  const errorInfo = trackErrors
    ? {
        message: error.message,
        ...(error.stack && { stack: error.stack }),
        type: error.constructor.name,
      }
    : undefined;
  return {
    executionId,
    operation: executionData.operation,
    startTime: new Date(executionData.startTime),
    endTime: new Date(endTime),
    duration: endTime - executionData.startTime,
    success: false,
    ...(errorInfo && { error: errorInfo }),
    metadata: {
      errorSource: 'onError-hook',
      contextType: context ? typeof context : 'none',
      hasContext: !!context,
    },
  };
}

/** Find the first active execution matching the given operation (and optionally the input). @internal */
export function findActiveExecution(
  activeExecutions: Map<string, { startTime: number; operation: string; input?: string }>,
  operation: string,
  input?: string,
):
  | {
      executionId: string;
      executionData: { startTime: number; operation: string; input?: string };
    }
  | undefined {
  for (const [executionId, executionData] of activeExecutions.entries()) {
    if (executionData.operation === operation) {
      if (input && executionData.input !== input) continue;
      return { executionId, executionData };
    }
  }
  return undefined;
}
