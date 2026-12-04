/**
 * Node-only OpenAI integrations that use the local filesystem.
 *
 * @example
 * ```typescript
 * import { FilePayloadLogger } from '@robota-sdk/agent-provider/openai/node';
 * ```
 */
export { FilePayloadLogger } from './loggers/file-payload-logger';
export { createManagedOpenAIProvider, type IManagedOpenAIOptions } from './managed-provider';
