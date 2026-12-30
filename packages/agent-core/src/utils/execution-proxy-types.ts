import type { IEventService } from '../interfaces/event-service';
import type { TUniversalValue } from '../interfaces/types';

/**
 * Configuration for execution proxy
 */
export interface IExecutionProxyConfig {
  eventService: IEventService;
  sourceType: 'agent' | 'tool';
  sourceId: string;
  enabledEvents?: {
    execution?: boolean;
    toolCall?: boolean;
    task?: boolean;
  };
}

/** Internal target shape for proxy interception */
export type TExecutionProxyTarget = Record<string, TUniversalValue>;

/** Internal args shape for proxy interception */
export type TExecutionProxyArgs = TUniversalValue[];

/**
 * Metadata extractor function type
 */
export type TMetadataExtractor = (
  target: TExecutionProxyTarget,
  methodName: string,
  args: TExecutionProxyArgs,
) => Record<string, TUniversalValue>;

/**
 * Method configuration for proxy
 */
export interface IMethodConfig {
  startEvent?: string;
  completeEvent?: string;
  errorEvent?: string;
  extractMetadata?: TMetadataExtractor;
  extractResult?: (result: TUniversalValue) => Record<string, TUniversalValue>;
}

/**
 * Return the string length of input, or 0 if not a string.
 */
export function getStringLength(input: TUniversalValue | undefined): number {
  return typeof input === 'string' ? input.length : 0;
}
