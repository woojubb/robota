import { isTokenCount } from '@robota-sdk/agent-core';

import { GROQ_LIST_PRICE_MODEL } from './model-prices';

import type OpenAI from 'openai';

/** Usage whose cached-token count is stated, the form a list price needs. */
export interface IGroqUsage extends OpenAI.CompletionUsage {
  prompt_tokens_details: { cached_tokens: number };
}

/**
 * The stream's chunk with Groq's nested `x_groq.usage` folded into the standard `usage` field, so
 * the assembler counts the call's tokens whatever model answered. A chunk that already carries
 * standard usage, or whose nested usage is not whole counts, is returned as it is.
 */
export function foldGroqStreamUsage(
  chunk: OpenAI.Chat.ChatCompletionChunk,
): OpenAI.Chat.ChatCompletionChunk {
  if (chunk.usage != null) return chunk;
  const nested = readUsageCounts(readField(readField(chunk, 'x_groq'), 'usage'));
  return nested === undefined ? chunk : { ...chunk, usage: nested };
}

/** Accumulate one request's final usage, including the native stream's nested usage form. */
export function createGroqStreamUsage() {
  let valid = true;
  let candidate: IGroqUsage | undefined;
  function observe(chunk: OpenAI.Chat.ChatCompletionChunk): void {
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
  }

  return {
    observe,
    get usage() {
      return valid ? candidate : undefined;
    },
  };
}

function hasOnlyTerminalMetadata(chunk: OpenAI.Chat.ChatCompletionChunk): boolean {
  return (
    Array.isArray(chunk.choices) &&
    chunk.choices.every((choice) => {
      const delta = readField(choice, 'delta');
      return (
        typeof readField(choice, 'finish_reason') === 'string' &&
        typeof delta === 'object' &&
        delta !== null &&
        !Array.isArray(delta) &&
        Object.entries(delta).every(
          ([field, value]) =>
            field === 'role' ||
            value == null ||
            value === '' ||
            (Array.isArray(value) && value.length === 0),
        )
      );
    })
  );
}

function isTerminalGroqChunk(chunk: OpenAI.Chat.ChatCompletionChunk): boolean {
  return (
    Array.isArray(chunk.choices) &&
    (chunk.choices.length === 0 ||
      chunk.choices.some((choice) => typeof readField(choice, 'finish_reason') === 'string'))
  );
}

/** A response or chunk of the priced model that carries nothing but model tokens. */
export function isGroqTokenOnlyResponse(
  response: OpenAI.Chat.ChatCompletion | OpenAI.Chat.ChatCompletionChunk,
): boolean {
  const tier = readField(response, 'service_tier');
  const extended = readField(response, 'x_groq');
  return (
    response.model === GROQ_LIST_PRICE_MODEL &&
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

/** Usage with whole token counts and a stated cached count that fits the prompt; otherwise undefined. */
export function readGroqUsage(value: unknown): IGroqUsage | undefined {
  const counts = readUsageCounts(value);
  const cached = counts?.prompt_tokens_details?.cached_tokens;
  return counts && cached !== undefined
    ? { ...counts, prompt_tokens_details: { cached_tokens: cached } }
    : undefined;
}

/** Whole token counts that add up, with the cached count only when it is stated and fits the prompt. */
function readUsageCounts(value: unknown): OpenAI.CompletionUsage | undefined {
  const prompt = readField(value, 'prompt_tokens');
  const completion = readField(value, 'completion_tokens');
  const total = readField(value, 'total_tokens');
  const details = readField(value, 'prompt_tokens_details');
  const cached = readField(details, 'cached_tokens');
  if (
    !isTokenCount(prompt) ||
    !isTokenCount(completion) ||
    !isTokenCount(total) ||
    total !== prompt + completion ||
    (details != null && (!isTokenCount(cached) || cached > prompt))
  ) {
    return undefined;
  }
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    ...(details != null && { prompt_tokens_details: { cached_tokens: cached as number } }),
  };
}

function sameUsage(first: IGroqUsage, second: IGroqUsage): boolean {
  return (
    first.prompt_tokens === second.prompt_tokens &&
    first.completion_tokens === second.completion_tokens &&
    first.prompt_tokens_details.cached_tokens === second.prompt_tokens_details.cached_tokens
  );
}

export function readField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;
}
