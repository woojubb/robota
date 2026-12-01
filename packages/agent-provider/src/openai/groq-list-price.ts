import { attestProviderEstimatedCost, verifiedProviderCallUsage } from '@robota-sdk/agent-core';

import type { TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const GROQ_MODEL = 'openai/gpt-oss-20b';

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

export function isGroqListPriceRequest(
  baseUrl: string,
  request: OpenAI.Chat.ChatCompletionCreateParams,
): boolean {
  const tier = readField(request, 'service_tier');
  const tools = readField(request, 'tools');
  return (
    (baseUrl === GROQ_BASE_URL || baseUrl === `${GROQ_BASE_URL}/`) &&
    request.model === GROQ_MODEL &&
    (tier === undefined || tier === 'on_demand') &&
    Object.keys(request).every((field) => INFERENCE_REQUEST_FIELDS.has(field)) &&
    (tools === undefined ||
      (Array.isArray(tools) && tools.every((tool) => readField(tool, 'type') === 'function')))
  );
}

export function isGroqCompletionsUrl(url: string | undefined): boolean {
  return url === `${GROQ_BASE_URL}/chat/completions`;
}

interface IGroqUsage extends OpenAI.CompletionUsage {
  prompt_tokens_details: { cached_tokens: number };
}

export function readGroqListPriceUsage(
  response: OpenAI.Chat.ChatCompletion,
): IGroqUsage | undefined {
  if (isGroqTokenOnlyResponse(response)) return readGroqUsage(response.usage);
  return undefined;
}

export function attestGroqListPrice(
  message: TUniversalMessage,
  requestedModel: string,
  usage: IGroqUsage | undefined,
): TUniversalMessage {
  const reportedModel = message.metadata?.['model'];
  if (requestedModel !== GROQ_MODEL && reportedModel !== GROQ_MODEL) return message;

  const estimate = requestedModel === GROQ_MODEL && reportedModel === GROQ_MODEL && usage !== undefined
    ? groqListPrice(message, usage)
    : null;
  return attestProviderEstimatedCost(message, estimate);
}

function groqListPrice(message: TUniversalMessage, usage: IGroqUsage): number | null {
  const { promptTokens, completionTokens, cacheReadTokens, provenance } =
    verifiedProviderCallUsage(message);
  const cachedTokens = usage.prompt_tokens_details.cached_tokens;
  if (
    provenance !== 'complete' ||
    promptTokens !== usage.prompt_tokens ||
    completionTokens !== usage.completion_tokens ||
    cacheReadTokens !== cachedTokens
  ) {
    return null;
  }

  // Published USD per million tokens for this exact on-demand model and endpoint.
  // https://console.groq.com/docs/model/openai/gpt-oss-20b
  return ((promptTokens - cachedTokens) * 0.17 + cachedTokens * 0.09 + completionTokens * 0.36) / 1e6;
}

/** Accumulate one request's final usage, including the native stream's nested usage form. */
export function createGroqStreamUsage() {
  let valid = true;
  let candidate: IGroqUsage | undefined;
  function observe(chunk: OpenAI.Chat.ChatCompletionChunk): OpenAI.Chat.ChatCompletionChunk | undefined {
    const extendedUsage = readField(readField(chunk, 'x_groq'), 'usage');
    if (!isGroqTokenOnlyResponse(chunk)) valid = false;
    // Content after a usage frame prevents those counts from describing the whole response.
    if (candidate && !hasOnlyTerminalMetadata(chunk)) valid = false;
    if (chunk.usage == null && extendedUsage == null) return;

    const top = readGroqUsage(chunk.usage);
    const nested = readGroqUsage(extendedUsage);
    const usage = top ?? nested;
    if (
      !isTerminalGroqChunk(chunk) ||
      usage === undefined ||
      (chunk.usage != null && top === undefined) ||
      (extendedUsage != null && nested === undefined) ||
      (top && nested && !sameUsage(top, nested)) ||
      (candidate && !sameUsage(candidate, usage))
    ) {
      valid = false;
      return;
    }
    candidate = usage;
    // Preserve the wire payload for the raw observer and feed the normalized counts to the assembler.
    return { ...chunk, usage };
  }

  return {
    observe,
    get usage() {
      return valid ? candidate : undefined;
    },
  };
}

function hasOnlyTerminalMetadata(chunk: OpenAI.Chat.ChatCompletionChunk): boolean {
  return Array.isArray(chunk.choices) && chunk.choices.every((choice) => {
    const delta = readField(choice, 'delta');
    return (
      typeof readField(choice, 'finish_reason') === 'string' &&
      typeof delta === 'object' && delta !== null && !Array.isArray(delta) &&
      Object.entries(delta).every(([field, value]) => (
        field === 'role' || value == null || value === '' || (Array.isArray(value) && value.length === 0)
      ))
    );
  });
}

export function isTerminalGroqChunk(chunk: OpenAI.Chat.ChatCompletionChunk): boolean {
  return Array.isArray(chunk.choices) && (
    chunk.choices.length === 0 ||
    chunk.choices.some((choice) => typeof readField(choice, 'finish_reason') === 'string')
  );
}

function isGroqTokenOnlyResponse(
  response: OpenAI.Chat.ChatCompletion | OpenAI.Chat.ChatCompletionChunk,
): boolean {
  const tier = readField(response, 'service_tier');
  const extended = readField(response, 'x_groq');
  return (
    response.model === GROQ_MODEL &&
    // Omitted request tiers are on-demand. Strict compatibility may report that as `default`.
    (tier == null || tier === 'on_demand' || tier === 'default') &&
    readField(response, 'usage_breakdown') == null &&
    readField(extended, 'usage_breakdown') == null &&
    readField(extended, 'error') == null &&
    Array.isArray(response.choices) &&
    response.choices.every((choice) => {
      const message = readField(choice, 'delta') ?? readField(choice, 'message');
      const executedTools = readField(message, 'executed_tools');
      return executedTools == null || (Array.isArray(executedTools) && executedTools.length === 0);
    })
  );
}

function readGroqUsage(value: unknown): IGroqUsage | undefined {
  const prompt = readField(value, 'prompt_tokens');
  const completion = readField(value, 'completion_tokens');
  const total = readField(value, 'total_tokens');
  const cached = readField(readField(value, 'prompt_tokens_details'), 'cached_tokens');
  if (
    !isTokenCount(prompt) || !isTokenCount(completion) || !isTokenCount(total) ||
    total !== prompt + completion || !isTokenCount(cached) || cached > prompt
  ) {
    return undefined;
  }

  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    prompt_tokens_details: { cached_tokens: cached },
  };
}

function sameUsage(first: IGroqUsage, second: IGroqUsage): boolean {
  return (
    first.prompt_tokens === second.prompt_tokens &&
    first.completion_tokens === second.completion_tokens &&
    first.prompt_tokens_details.cached_tokens === second.prompt_tokens_details.cached_tokens
  );
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;
}
