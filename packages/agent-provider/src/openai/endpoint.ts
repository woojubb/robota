import { isOnEndpoint, readClientBaseUrl } from '../openai-compatible/call-billing';

import type { IOpenAICompatibleBilling } from '../openai-compatible/call-billing';

/** OpenAI's own API base: the one endpoint its prices, effort table and vendor-default answers describe. */
export const OPENAI_ENDPOINT = 'https://api.openai.com/v1';

/**
 * OpenAI's own prices are applied downstream by model name, so on its endpoint the rule states
 * nothing; anywhere else the cost is unknown.
 */
export const OPENAI_BILLING: IOpenAICompatibleBilling = { endpoints: [OPENAI_ENDPOINT] };

/**
 * The one condition: not behind an executor, and the base URL the client sends to is OpenAI's. It
 * answers the cost rule, the effort table and the vendor-default question alike.
 */
export function servesOpenAIEndpoint(client: object | undefined, hasExecutor: boolean): boolean {
  return !hasExecutor && isOnEndpoint(readClientBaseUrl(client), [OPENAI_ENDPOINT]);
}
