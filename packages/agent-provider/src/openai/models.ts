import { projectVendorModels } from '../model-rows.js';

import type { IModelRow, IVendorModels } from '../model-rows.js';
import type { IModelPrice } from '@robota-sdk/agent-core';

/** Standard-tier list prices, USD per million tokens; OpenAI declares no cache write rate. */
function price(
  inputPerMillion: number,
  cacheReadPerMillion: number,
  outputPerMillion: number,
): IModelPrice {
  return { inputPerMillion, outputPerMillion, cacheReadPerMillion };
}

/** A model whose hosted web search bills per call, search content tokens at the model's own rates. */
function priceWithSearch(
  inputPerMillion: number,
  cacheReadPerMillion: number,
  outputPerMillion: number,
): IModelPrice {
  return {
    ...price(inputPerMillion, cacheReadPerMillion, outputPerMillion),
    unitRates: { webSearchCall: 0.01 },
  };
}

const ROWS: Readonly<Record<string, IModelRow>> = {
  'gpt-5.1': {
    displayName: 'GPT-5.1',
    lifecycle: 'deprecated',
    limits: { contextWindow: 400_000, maxOutput: 128_000 },
    price: priceWithSearch(1.25, 0.125, 10),
    // The adapter deliberately declares no prefix or vendor-wide fallback: a model with no row stays
    // `not-applied` until its documented controls and default are added here.
    effort: {
      supportedEfforts: ['none', 'low', 'medium', 'high'],
      defaultEffort: 'none',
      nativeControlId: 'responses.reasoning.effort',
    },
  },
  'gpt-4.1': {
    displayName: 'GPT-4.1',
    lifecycle: 'deprecated',
    limits: { contextWindow: 1_047_576, maxOutput: 32_768 },
    price: priceWithSearch(2, 0.5, 8),
  },
  'gpt-4.1-mini': {
    displayName: 'GPT-4.1 mini',
    lifecycle: 'deprecated',
    limits: { contextWindow: 1_047_576, maxOutput: 32_768 },
    // No search rate: search content bills as a fixed block of input tokens per call that the usage
    // may not include, so a call that searched has no estimate.
    price: price(0.4, 0.1, 1.6),
  },
  'gpt-4o': {
    displayName: 'GPT-4o',
    lifecycle: 'deprecated',
    limits: { contextWindow: 128_000, maxOutput: 16_384 },
    price: priceWithSearch(2.5, 1.25, 10),
  },
  'gpt-4o-mini': {
    displayName: 'GPT-4o mini',
    lifecycle: 'deprecated',
    limits: { contextWindow: 128_000, maxOutput: 16_384 },
    // No search rate, as for gpt-4.1-mini: a call that searched has no estimate.
    price: price(0.15, 0.075, 0.6),
  },
  // Shut down on the vendor's API: its facts stay answerable for old usage records.
  o3: {
    displayName: 'o3',
    lifecycle: 'unavailable',
    limits: { contextWindow: 200_000, maxOutput: 100_000 },
    price: price(2, 0.5, 8),
  },
};

/** OpenAI's model facts, one dated row per model; every table the adapter reads is projected from it. */
export const OPENAI_MODELS: IVendorModels = {
  sources: {
    models: {
      verifiedAt: '2026-12-14',
      sourceUrl: 'https://developers.openai.com/api/docs/models',
    },
    limits: {
      verifiedAt: '2026-12-14',
      sourceUrl: 'https://developers.openai.com/api/docs/models',
    },
    price: {
      verifiedAt: '2026-12-14',
      sourceUrl: 'https://developers.openai.com/api/docs/pricing',
    },
    effort: {
      verifiedAt: '2026-09-11',
      sourceUrl: 'https://platform.openai.com/docs/api-reference/responses',
    },
  },
  rows: ROWS,
  snapshots: {
    'gpt-5.1-2025-11-13': 'gpt-5.1',
    'gpt-4.1-2025-04-14': 'gpt-4.1',
    'gpt-4.1-mini-2025-04-14': 'gpt-4.1-mini',
    'gpt-4o-2024-08-06': 'gpt-4o',
    'gpt-4o-2024-11-20': 'gpt-4o',
    'gpt-4o-mini-2024-07-18': 'gpt-4o-mini',
    'o3-2025-04-16': 'o3',
  },
};

export const OPENAI_TABLES = projectVendorModels(OPENAI_MODELS);
