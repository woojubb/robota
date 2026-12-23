import { projectVendorModels } from '../model-rows.js';

import type { IModelRow, IVendorModels } from '../model-rows.js';
import type {
  IModelEffortCapability,
  IModelLimits,
  IModelPrice,
  IModelRates,
} from '@robota-sdk/agent-core';

const STANDARD_WINDOW: IModelLimits = { contextWindow: 400_000, maxOutput: 128_000 };
const LARGE_WINDOW: IModelLimits = { contextWindow: 1_050_000, maxOutput: 128_000 };
// The vendor states a maximum input on the pages of some models only.
const STANDARD_WINDOW_WITH_INPUT: IModelLimits = { ...STANDARD_WINDOW, maxInput: 272_000 };
const LARGE_WINDOW_WITH_INPUT: IModelLimits = { ...LARGE_WINDOW, maxInput: 922_000 };

/**
 * Standard-tier list prices, USD per million tokens. A rate the vendor does not list is left out: the
 * tokens it would cover bill as input. The cache write rate is the 30-minute one, the vendor's default.
 * It applies to the writes the Responses usage counts: the vendor calls the Chat Completions count
 * unadjusted and does not say how it relates to the cached tokens, so there written tokens bill as
 * input and the estimate is that much low.
 */
function rates(
  inputPerMillion: number,
  cacheReadPerMillion: number | undefined,
  outputPerMillion: number,
  cacheWritePerMillion?: number,
): IModelRates {
  return {
    inputPerMillion,
    outputPerMillion,
    ...(cacheReadPerMillion !== undefined && { cacheReadPerMillion }),
    ...(cacheWritePerMillion !== undefined && { cacheWritePerMillion }),
  };
}

/**
 * A model whose hosted web search bills per call, search content tokens at the model's own rates; some
 * models charge a whole request more once its input is long.
 */
function priceWithSearch(short: IModelRates, long?: IModelRates): IModelPrice {
  return {
    ...short,
    unitRates: { webSearchCall: 0.01 },
    ...(long && { longPrompt: { aboveInputTokens: 272_000, ...long } }),
  };
}

/** No default is stated for a model whose vendor pages name none. */
function effort(
  supportedEfforts: IModelEffortCapability['supportedEfforts'],
  defaultEffort?: IModelEffortCapability['defaultEffort'],
): IModelEffortCapability {
  return {
    supportedEfforts,
    ...(defaultEffort !== undefined && { defaultEffort }),
    nativeControlId: 'responses.reasoning.effort',
  };
}

const LOW_TO_MAX = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const NONE_TO_MAX = ['none', ...LOW_TO_MAX] as const;
const NONE_TO_XHIGH = ['none', 'low', 'medium', 'high', 'xhigh'] as const;
const MEDIUM_TO_XHIGH = ['medium', 'high', 'xhigh'] as const;

// The adapter deliberately declares no prefix or vendor-wide fallback: a model with no row, or whose
// row has no effort, stays `not-applied` until its documented controls are added here.
const ROWS: Readonly<Record<string, IModelRow>> = {
  'gpt-6.3-astra': {
    displayName: 'GPT-6.3 Astra',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(8, 0.4, 40, 10), rates(16, 0.8, 60, 20)),
    // The default is stated by https://developers.openai.com/api/docs/guides/reasoning
    effort: effort(LOW_TO_MAX, 'medium'),
  },
  'gpt-6.2-sol': {
    displayName: 'GPT-6.2 Sol',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(2, 0.1, 10, 2.5), rates(4, 0.2, 15, 5)),
    // Stated, as for gpt-6.2-astra, by https://developers.openai.com/api/docs/guides/deployment-checklist
    effort: effort(LOW_TO_MAX),
  },
  'gpt-6.2-astra': {
    displayName: 'GPT-6.2 Astra',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(8, 0.4, 40, 10), rates(16, 0.8, 60, 20)),
    effort: effort(LOW_TO_MAX),
  },
  'gpt-6.1-sol': {
    displayName: 'GPT-6.1 Sol',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(2, 0.1, 10, 2.5), rates(4, 0.2, 15, 5)),
    effort: effort(LOW_TO_MAX, 'medium'),
  },
  'gpt-6.1-terra': {
    displayName: 'GPT-6.1 Terra',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(1, 0.05, 5, 1.25), rates(2, 0.1, 7.5, 2.5)),
    effort: effort(NONE_TO_MAX, 'medium'),
  },
  'gpt-6-astra': {
    displayName: 'GPT-6 Astra',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(10, 1, 50, 12.5), rates(20, 2, 75, 25)),
    effort: effort(LOW_TO_MAX),
  },
  'gpt-6-sol': {
    displayName: 'GPT-6 Sol',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(2, 0.2, 10, 2.5), rates(4, 0.4, 15, 5)),
    effort: effort(NONE_TO_MAX, 'medium'),
  },
  'gpt-6-luna': {
    displayName: 'GPT-6 Luna',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(0.1, 0.01, 0.5, 0.125), rates(0.2, 0.02, 0.75, 0.25)),
    effort: effort(NONE_TO_MAX, 'medium'),
  },
  'gpt-5.6-sol': {
    displayName: 'GPT-5.6 Sol',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(5, 0.5, 30, 6.25), rates(10, 1, 45, 12.5)),
    effort: effort(NONE_TO_MAX, 'medium'),
  },
  'gpt-5.6-terra': {
    displayName: 'GPT-5.6 Terra',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(2, 0.2, 12, 2.5), rates(4, 0.4, 18, 5)),
    effort: effort(NONE_TO_MAX, 'medium'),
  },
  'gpt-5.6-luna': {
    displayName: 'GPT-5.6 Luna',
    limits: LARGE_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(0.2, 0.02, 1.2, 0.25), rates(0.4, 0.04, 1.8, 0.5)),
    effort: effort(NONE_TO_MAX, 'medium'),
  },
  'gpt-5.5': {
    displayName: 'GPT-5.5',
    limits: LARGE_WINDOW,
    price: priceWithSearch(rates(5, 0.5, 30), rates(10, 1, 45)),
    effort: effort(NONE_TO_XHIGH, 'medium'),
  },
  'gpt-5.5-pro': {
    displayName: 'GPT-5.5 Pro',
    limits: LARGE_WINDOW,
    price: priceWithSearch(rates(30, undefined, 180), rates(60, undefined, 270)),
    effort: effort(MEDIUM_TO_XHIGH, 'high'),
  },
  'gpt-5.4': {
    displayName: 'GPT-5.4',
    limits: LARGE_WINDOW,
    price: priceWithSearch(rates(2.5, 0.25, 15), rates(5, 0.5, 22.5)),
    effort: effort(NONE_TO_XHIGH, 'none'),
  },
  'gpt-5.4-pro': {
    displayName: 'GPT-5.4 Pro',
    limits: LARGE_WINDOW,
    price: priceWithSearch(rates(30, undefined, 180), rates(60, undefined, 270)),
    effort: effort(MEDIUM_TO_XHIGH, 'medium'),
  },
  'gpt-5.4-mini': {
    displayName: 'GPT-5.4 mini',
    limits: STANDARD_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(0.75, 0.075, 4.5)),
    effort: effort(NONE_TO_XHIGH, 'none'),
  },
  'gpt-5.4-nano': {
    displayName: 'GPT-5.4 nano',
    lifecycle: 'deprecated',
    limits: STANDARD_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(0.2, 0.02, 1.25)),
    effort: effort(NONE_TO_XHIGH, 'none'),
  },
  'gpt-5.3-codex': {
    displayName: 'GPT-5.3-Codex',
    lifecycle: 'deprecated',
    limits: STANDARD_WINDOW_WITH_INPUT,
    price: priceWithSearch(rates(1.75, 0.175, 14)),
    effort: effort(['low', 'medium', 'high', 'xhigh']),
  },
  'gpt-5.2': {
    displayName: 'GPT-5.2',
    limits: STANDARD_WINDOW,
    price: priceWithSearch(rates(1.75, 0.175, 14)),
    effort: effort(NONE_TO_XHIGH, 'none'),
  },
  'gpt-5.2-pro': {
    displayName: 'GPT-5.2 Pro',
    limits: STANDARD_WINDOW,
    price: priceWithSearch(rates(21, undefined, 168)),
    effort: effort(MEDIUM_TO_XHIGH),
  },
  'gpt-5.1': {
    displayName: 'GPT-5.1',
    lifecycle: 'deprecated',
    limits: STANDARD_WINDOW,
    price: priceWithSearch(rates(1.25, 0.125, 10)),
    effort: effort(['none', 'low', 'medium', 'high'], 'none'),
  },
  'gpt-4.1': {
    displayName: 'GPT-4.1',
    lifecycle: 'deprecated',
    limits: { contextWindow: 1_047_576, maxOutput: 32_768 },
    price: priceWithSearch(rates(2, 0.5, 8)),
  },
  'gpt-4.1-mini': {
    displayName: 'GPT-4.1 mini',
    lifecycle: 'deprecated',
    limits: { contextWindow: 1_047_576, maxOutput: 32_768 },
    // No search rate: search content bills as a fixed block of input tokens per call that the usage
    // may not include, so a call that searched has no estimate.
    price: rates(0.4, 0.1, 1.6),
  },
  'gpt-4o': {
    displayName: 'GPT-4o',
    lifecycle: 'deprecated',
    limits: { contextWindow: 128_000, maxOutput: 16_384 },
    price: priceWithSearch(rates(2.5, 1.25, 10)),
  },
  'gpt-4o-mini': {
    displayName: 'GPT-4o mini',
    lifecycle: 'deprecated',
    limits: { contextWindow: 128_000, maxOutput: 16_384 },
    // No search rate, as for gpt-4.1-mini: a call that searched has no estimate.
    price: rates(0.15, 0.075, 0.6),
  },
  // Shut down on the vendor's API: its facts stay answerable for old usage records.
  o3: {
    displayName: 'o3',
    lifecycle: 'unavailable',
    limits: { contextWindow: 200_000, maxOutput: 100_000 },
    price: rates(2, 0.5, 8),
  },
};

/** OpenAI's model facts, one dated row per model; every table the adapter reads is projected from it. */
export const OPENAI_MODELS: IVendorModels = {
  sources: {
    models: {
      verifiedAt: '2026-12-24',
      sourceUrl: 'https://developers.openai.com/api/docs/models',
    },
    limits: {
      verifiedAt: '2026-12-24',
      sourceUrl: 'https://developers.openai.com/api/docs/models',
    },
    price: {
      verifiedAt: '2026-12-24',
      sourceUrl: 'https://developers.openai.com/api/docs/pricing',
    },
    effort: {
      verifiedAt: '2026-12-24',
      sourceUrl: 'https://developers.openai.com/api/docs/models',
    },
  },
  rows: ROWS,
  snapshots: {
    'gpt-5.5-2026-04-23': 'gpt-5.5',
    'gpt-5.5-pro-2026-04-23': 'gpt-5.5-pro',
    'gpt-5.4-2026-03-05': 'gpt-5.4',
    'gpt-5.4-pro-2026-03-05': 'gpt-5.4-pro',
    'gpt-5.4-mini-2026-03-17': 'gpt-5.4-mini',
    'gpt-5.4-nano-2026-03-17': 'gpt-5.4-nano',
    'gpt-5.2-2025-12-11': 'gpt-5.2',
    'gpt-5.2-pro-2025-12-11': 'gpt-5.2-pro',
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
