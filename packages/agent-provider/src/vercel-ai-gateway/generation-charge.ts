import type {
  IOpenAICompatibleCharge,
  IOpenAICompatibleChargeObserver,
} from '../openai-compatible/index.js';
import type OpenAI from 'openai';

const GENERATION_ID = /^gen_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;

interface IStatedUsage {
  prompt: number;
  completion: number;
  total: number;
  /** The charge the gateway states in this usage; null for a bring-your-own-key or unreadable cost. */
  cost: number | null;
}

/**
 * The gateway states each call's charge in the usage of the reply itself. The charge trusts that
 * cost only when the response or stream the call itself received carried one generation ID, the
 * model that was asked for and consistent token counts, so no later payload observer can supply or
 * change them. A bring-your-own-key call is not the gateway's debit and stays unknown.
 */
export const VERCEL_AI_GATEWAY_GENERATION_CHARGE: IOpenAICompatibleCharge = {
  basis: 'billed',
  begin(call): IOpenAICompatibleChargeObserver {
    const model = call.request.model;
    let valid = true;
    let id: string | undefined;
    let stated: IStatedUsage | undefined;
    let firstChoiceSeen = false;

    return {
      observeCompletion(response) {
        if (!isGenerationId(response.id) || response.model !== model) {
          valid = false;
          return;
        }
        id = response.id;
        stated = readStatedUsage(response.usage);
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
        if (stated && !hasOnlyTerminalMetadata(chunk.choices)) valid = false;

        if (chunk.usage == null) return;
        const next = readStatedUsage(chunk.usage);
        if (
          !firstChoiceSeen ||
          !chunk.choices.every((choice) => typeof choice.finish_reason === 'string') ||
          next === undefined ||
          (stated &&
            (next.prompt !== stated.prompt ||
              next.completion !== stated.completion ||
              next.cost !== stated.cost))
        ) {
          valid = false;
        }
        stated = next;
      },
      async settle(reply) {
        const usage = reply.usage;
        if (
          !valid ||
          id === undefined ||
          stated === undefined ||
          reply.aborted ||
          call.signal?.aborted ||
          reply.model !== model ||
          usage.provenance !== 'complete' ||
          usage.promptTokens !== stated.prompt ||
          usage.completionTokens !== stated.completion ||
          usage.totalTokens !== stated.total
        ) {
          return null;
        }
        return stated.cost;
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

function readStatedUsage(usage: OpenAI.CompletionUsage | undefined): IStatedUsage | undefined {
  if (!usage) return undefined;
  const { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total } = usage;
  if (
    !Number.isSafeInteger(prompt) ||
    prompt < 0 ||
    !Number.isSafeInteger(completion) ||
    completion < 0 ||
    !Number.isSafeInteger(total) ||
    total !== prompt + completion
  ) {
    return undefined;
  }
  const { cost, is_byok: byok } = usage as { cost?: unknown; is_byok?: unknown };
  const charged =
    byok === false && typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
  return { prompt, completion, total, cost: charged };
}
