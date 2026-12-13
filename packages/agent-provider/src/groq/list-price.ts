import { estimateCallCost, readCallUsage } from '@robota-sdk/agent-core';

import { GROQ_LIST_PRICE_MODEL, GROQ_MODEL_PRICES } from './model-prices';
import {
  createGroqStreamUsage,
  isGroqTokenOnlyResponse,
  readField,
  readGroqUsage,
} from './stream-usage';

import type { IGroqUsage } from './stream-usage';
import type {
  IOpenAICompatibleCharge,
  IOpenAICompatibleChargedCall,
  IOpenAICompatibleChargeObserver,
  IOpenAICompatibleReplyFacts,
} from '../openai-compatible/index.js';

// Extra native options can select services whose prices are outside the model's token rates.
const INFERENCE_REQUEST_FIELDS: ReadonlySet<string> = new Set([
  'model',
  'messages',
  'service_tier',
  'temperature',
  'max_tokens',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'response_format',
  'stream',
  'stream_options',
]);

/**
 * Groq's on-demand list price for the one model whose rates are verified, as an estimate: the
 * request, the response and the stream must all be plain model tokens, and the usage Groq reported
 * must agree with the usage the reply carries. Anything else is unknown.
 */
export const GROQ_LIST_PRICE_CHARGE: IOpenAICompatibleCharge = {
  basis: 'estimated',
  begin(call): IOpenAICompatibleChargeObserver | undefined {
    if (!isGroqListPriceRequest(call.request)) return undefined;
    let completionUsage: IGroqUsage | undefined;
    const stream = createGroqStreamUsage();
    return {
      observeCompletion(completion) {
        completionUsage = isGroqTokenOnlyResponse(completion)
          ? readGroqUsage(completion.usage)
          : undefined;
      },
      observeChunk: (chunk) => stream.observe(chunk),
      settle: (reply) => listPriceUsd(reply, completionUsage ?? stream.usage),
    };
  },
};

function isGroqListPriceRequest(request: IOpenAICompatibleChargedCall['request']): boolean {
  const tier = readField(request, 'service_tier');
  const tools = readField(request, 'tools');
  return (
    request.model === GROQ_LIST_PRICE_MODEL &&
    (tier === undefined || tier === 'on_demand') &&
    Object.keys(request).every((field) => INFERENCE_REQUEST_FIELDS.has(field)) &&
    (tools === undefined ||
      (Array.isArray(tools) && tools.every((tool) => readField(tool, 'type') === 'function')))
  );
}

function listPriceUsd(
  reply: IOpenAICompatibleReplyFacts,
  wire: IGroqUsage | undefined,
): number | null {
  const { usage } = reply;
  if (
    wire === undefined ||
    reply.model !== GROQ_LIST_PRICE_MODEL ||
    usage.provenance !== 'complete' ||
    usage.promptTokens !== wire.prompt_tokens ||
    usage.completionTokens !== wire.completion_tokens ||
    usage.cacheReadTokens !== wire.prompt_tokens_details.cached_tokens
  ) {
    return null;
  }
  const cost = estimateCallCost(
    GROQ_MODEL_PRICES.models[GROQ_LIST_PRICE_MODEL],
    readCallUsage(usage),
  );
  return cost.status === 'estimated' ? cost.amountMicroUsd / 1e6 : null;
}
