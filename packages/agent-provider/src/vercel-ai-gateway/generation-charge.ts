import { lookUpGenerationCharge } from './generation-receipt';

import type {
  IOpenAICompatibleCharge,
  IOpenAICompatibleChargeObserver,
} from '../openai-compatible/index.js';
import type OpenAI from 'openai';

const GENERATION_ID = /^gen_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;

interface ITokenCounts {
  prompt: number;
  completion: number;
  total: number;
}

/**
 * The gateway debits an account per generation and states the amount only in a receipt it keeps
 * under the generation's ID. The charge trusts the ID and the token counts only when the response
 * or stream the call itself received carried them consistently for the model that was asked for,
 * so no later payload observer can supply or change them.
 */
export const VERCEL_AI_GATEWAY_GENERATION_CHARGE: IOpenAICompatibleCharge = {
  basis: 'billed',
  begin(call): IOpenAICompatibleChargeObserver {
    const model = call.request.model;
    let valid = true;
    let id: string | undefined;
    let counts: ITokenCounts | undefined;
    let firstChoiceSeen = false;

    return {
      observeCompletion(response) {
        if (!isGenerationId(response.id) || response.model !== model) {
          valid = false;
          return;
        }
        id = response.id;
        counts = readTokenCounts(response.usage);
      },
      observeChunk(chunk) {
        if (chunk.id != null) {
          if (!isGenerationId(chunk.id) || (id !== undefined && chunk.id !== id)) valid = false;
          else id = chunk.id;
        }
        if (chunk.model != null && chunk.model !== model) valid = false;

        if (!Array.isArray(chunk.choices)) {
          valid = false;
          return;
        }
        if (chunk.choices.length > 0 && !firstChoiceSeen) {
          firstChoiceSeen = true;
          if (!isGenerationId(chunk.id) || chunk.model !== model) valid = false;
        }
        if (counts && !hasOnlyTerminalMetadata(chunk.choices)) valid = false;

        if (chunk.usage == null) return;
        const next = readTokenCounts(chunk.usage);
        if (
          !firstChoiceSeen ||
          !chunk.choices.every((choice) => typeof choice.finish_reason === 'string') ||
          next === undefined ||
          (counts && (next.prompt !== counts.prompt || next.completion !== counts.completion))
        ) {
          valid = false;
        }
        counts = next;
      },
      async settle(reply) {
        const usage = reply.usage;
        if (
          !valid ||
          id === undefined ||
          counts === undefined ||
          reply.aborted ||
          call.signal?.aborted ||
          reply.model !== model ||
          usage.provenance !== 'complete' ||
          usage.promptTokens !== counts.prompt ||
          usage.completionTokens !== counts.completion ||
          usage.totalTokens !== counts.total
        ) {
          return null;
        }
        return lookUpGenerationCharge(call.client, { id, model }, call.signal);
      },
    };
  },
};

function hasOnlyTerminalMetadata(choices: OpenAI.Chat.ChatCompletionChunk['choices']): boolean {
  return choices.every(
    (choice) =>
      typeof choice.finish_reason === 'string' &&
      Object.entries(choice.delta ?? {}).every(
        ([field, value]) =>
          field === 'role' ||
          value == null ||
          value === '' ||
          (Array.isArray(value) && value.length === 0),
      ),
  );
}

function isGenerationId(value: unknown): value is string {
  return typeof value === 'string' && GENERATION_ID.test(value);
}

function readTokenCounts(usage: OpenAI.CompletionUsage | undefined): ITokenCounts | undefined {
  if (!usage) return undefined;
  const { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total } = usage;
  return Number.isSafeInteger(prompt) &&
    prompt >= 0 &&
    Number.isSafeInteger(completion) &&
    completion >= 0 &&
    Number.isSafeInteger(total) &&
    total === prompt + completion
    ? { prompt, completion, total }
    : undefined;
}
