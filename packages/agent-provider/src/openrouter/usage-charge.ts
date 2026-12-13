import type {
  IOpenAICompatibleCharge,
  IOpenAICompatibleChargeObserver,
} from '../openai-compatible/index.js';
import type OpenAI from 'openai';

/**
 * OpenRouter debits an account per request and reports the amount as `usage.cost` on the response,
 * or on the first terminal usage frame of a stream. The amount is the service's own debit, and only
 * its own Chat Completions endpoint can attest it.
 */
export const OPENROUTER_USAGE_CHARGE: IOpenAICompatibleCharge = {
  basis: 'billed',
  begin(): IOpenAICompatibleChargeObserver {
    let cost: number | null = null;
    let terminalSeen = false;
    return {
      observeCompletion(completion) {
        cost = readCost(completion.usage);
      },
      observeChunk(chunk) {
        if (terminalSeen || chunk.choices?.length !== 0 || !chunk.usage) return;
        terminalSeen = true;
        cost = readCost(chunk.usage);
      },
      settle: () => cost,
    };
  },
};

function readCost(usage: OpenAI.CompletionUsage | null | undefined): number | null {
  const cost = (usage as { cost?: unknown } | null | undefined)?.cost;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
}
