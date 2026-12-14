import type { IProviderModelLimitsTable, IProviderModelPriceTable } from '@robota-sdk/agent-core';

/** The one model whose on-demand token rates are verified for Groq's own endpoint. */
export const GROQ_LIST_PRICE_MODEL = 'openai/gpt-oss-20b';

const MODEL_PAGE = 'https://console.groq.com/docs/model/openai/gpt-oss-20b';

/**
 * Groq's on-demand list price, USD per million tokens. Cached input is a subset of the prompt
 * tokens and bills at its own rate. A rate holds only on Groq's endpoint, so it is applied by
 * `GroqProvider` to calls that endpoint answered and is never registered by model name.
 */
export const GROQ_MODEL_PRICES: IProviderModelPriceTable = {
  sourceUrl: MODEL_PAGE,
  verifiedAt: '2026-12-14',
  models: {
    [GROQ_LIST_PRICE_MODEL]: {
      inputPerMillion: 0.17,
      cacheReadPerMillion: 0.09,
      outputPerMillion: 0.36,
    },
  },
};

export const GROQ_MODEL_LIMITS: IProviderModelLimitsTable = {
  sourceUrl: MODEL_PAGE,
  verifiedAt: '2026-12-14',
  models: {
    [GROQ_LIST_PRICE_MODEL]: { contextWindow: 131_072, maxOutput: 65_536 },
  },
};
