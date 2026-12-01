import type OpenAI from 'openai';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

type TReadOpenRouterCharge = (usage?: OpenAI.CompletionUsage | null) => number | null;

/** Only the official Chat Completions endpoint can attest the charge debited by OpenRouter. */
export function openRouterChargeReader(
  baseUrl: string,
  responseUrl: string | undefined,
): TReadOpenRouterCharge | undefined {
  if (baseUrl !== OPENROUTER_BASE_URL && baseUrl !== `${OPENROUTER_BASE_URL}/`) return undefined;
  if (responseUrl !== `${OPENROUTER_BASE_URL}/chat/completions`) return () => null;
  return (usage) => {
    const cost = (usage as (OpenAI.CompletionUsage & { cost?: unknown }) | undefined | null)?.cost;
    return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
  };
}
