import { projectVendorModels } from '../model-rows.js';

import type { IModelRow, IVendorModels } from '../model-rows.js';
import type {
  IModelEffortCapability,
  IModelLimits,
  IModelPrice,
  IModelRates,
} from '@robota-sdk/agent-core';

const MILLION_TOKENS: IModelLimits = { contextWindow: 1_000_000, maxOutput: 128_000 };
const STANDARD_WINDOW: IModelLimits = { contextWindow: 200_000, maxOutput: 64_000 };

/** List prices, USD per million tokens; the cache write rate is the 5-minute-TTL rate this adapter's markers use. */
function rates(
  inputPerMillion: number,
  cacheWritePerMillion: number,
  cacheReadPerMillion: number,
  outputPerMillion: number,
): IModelRates {
  return { inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion };
}

/**
 * A model's price: its token rates plus the per-search rate, which is the same on every model (search
 * results bill as input tokens, which usage already counts). Web fetch is free.
 */
function price(
  inputPerMillion: number,
  cacheWritePerMillion: number,
  cacheReadPerMillion: number,
  outputPerMillion: number,
): IModelPrice {
  return {
    ...rates(inputPerMillion, cacheWritePerMillion, cacheReadPerMillion, outputPerMillion),
    unitRates: { webSearch: 0.01 },
  };
}

const STANDARD_OPUS_PRICE = price(5, 6.25, 0.5, 25);
const STANDARD_SONNET_PRICE = price(3, 3.75, 0.3, 15);

function effort(
  supportedEfforts: IModelEffortCapability['supportedEfforts'],
  defaultEffort: IModelEffortCapability['defaultEffort'],
): IModelEffortCapability {
  return { supportedEfforts, defaultEffort, nativeControlId: 'output_config.effort' };
}

const UP_TO_HIGH = effort(['low', 'medium', 'high'], 'high');
const UP_TO_MAX = effort(['low', 'medium', 'high', 'max'], 'high');
const UP_TO_XHIGH_MAX = effort(['low', 'medium', 'high', 'xhigh', 'max'], 'high');
const UP_TO_XHIGH_MAX_MEDIUM = effort(['low', 'medium', 'high', 'xhigh', 'max'], 'medium');

const ROWS: Readonly<Record<string, IModelRow>> = {
  'claude-fable-5-2': {
    displayName: 'Claude Fable 5.2',
    limits: MILLION_TOKENS,
    price: price(8, 10, 0.2, 40),
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-opus-5-5': {
    displayName: 'Claude Opus 5.5',
    limits: MILLION_TOKENS,
    price: price(4, 5, 0.2, 20),
    effort: UP_TO_XHIGH_MAX_MEDIUM,
  },
  'claude-sonnet-5-5': {
    displayName: 'Claude Sonnet 5.5',
    limits: MILLION_TOKENS,
    price: price(2, 2.5, 0.1, 10),
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-haiku-5-5': {
    displayName: 'Claude Haiku 5.5',
    limits: MILLION_TOKENS,
    price: {
      ...price(0.1, 0.125, 0.01, 0.5),
      longPrompt: { aboveInputTokens: 100_000, ...rates(0.5, 0.625, 0.05, 2.5) },
    },
    effort: UP_TO_XHIGH_MAX_MEDIUM,
  },
  'claude-fable-5-1': {
    displayName: 'Claude Fable 5.1',
    limits: MILLION_TOKENS,
    price: price(10, 12.5, 0.25, 50),
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-fable-5': {
    displayName: 'Claude Fable 5',
    limits: MILLION_TOKENS,
    price: price(10, 12.5, 1, 50),
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-opus-5': {
    displayName: 'Claude Opus 5',
    limits: MILLION_TOKENS,
    price: STANDARD_OPUS_PRICE,
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-sonnet-5': {
    displayName: 'Claude Sonnet 5',
    limits: MILLION_TOKENS,
    price: price(2, 2.5, 0.2, 10),
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-opus-4-8': {
    displayName: 'Claude Opus 4.8',
    limits: MILLION_TOKENS,
    price: STANDARD_OPUS_PRICE,
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-opus-4-7': {
    displayName: 'Claude Opus 4.7',
    limits: MILLION_TOKENS,
    price: STANDARD_OPUS_PRICE,
    effort: UP_TO_XHIGH_MAX,
  },
  'claude-opus-4-6': {
    displayName: 'Claude Opus 4.6',
    limits: MILLION_TOKENS,
    price: STANDARD_OPUS_PRICE,
    effort: UP_TO_MAX,
  },
  'claude-sonnet-4-6': {
    displayName: 'Claude Sonnet 4.6',
    limits: MILLION_TOKENS,
    price: STANDARD_SONNET_PRICE,
    effort: UP_TO_MAX,
  },
  'claude-haiku-4-5': {
    displayName: 'Claude Haiku 4.5',
    limits: STANDARD_WINDOW,
    price: price(1, 1.25, 0.1, 5),
  },
  // Retired on the vendor's API (still served elsewhere): its facts stay answerable, the catalog does not offer it.
  'claude-sonnet-4-5': {
    displayName: 'Claude Sonnet 4.5',
    lifecycle: 'unavailable',
    limits: STANDARD_WINDOW,
    price: STANDARD_SONNET_PRICE,
  },
  // https://platform.claude.com/docs/en/about-claude/model-deprecations
  'claude-opus-4-5': {
    displayName: 'Claude Opus 4.5',
    lifecycle: 'deprecated',
    limits: STANDARD_WINDOW,
    price: STANDARD_OPUS_PRICE,
    effort: UP_TO_HIGH,
  },
};

/** Anthropic's model facts, one dated row per model; every table the adapter reads is projected from it. */
export const ANTHROPIC_MODELS: IVendorModels = {
  sources: {
    models: {
      verifiedAt: '2026-12-14',
      sourceUrl: 'https://platform.claude.com/docs/en/models/overview',
    },
    limits: {
      verifiedAt: '2026-12-14',
      sourceUrl: 'https://platform.claude.com/docs/en/models/overview',
    },
    price: {
      verifiedAt: '2026-12-14',
      sourceUrl: 'https://platform.claude.com/docs/en/about-claude/pricing',
    },
    // `xhigh` is documented for Opus 4.7 and later and for the 5 family; Opus 4.6 and Sonnet 4.6 stop at
    // `max` and Opus 4.5 at `high`. Unknown models deliberately have no entry.
    effort: {
      verifiedAt: '2026-12-01',
      sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/effort',
    },
  },
  rows: ROWS,
  snapshots: {
    'claude-haiku-4-5-20251001': 'claude-haiku-4-5',
    'claude-sonnet-4-5-20250929': 'claude-sonnet-4-5',
    'claude-opus-4-5-20251101': 'claude-opus-4-5',
  },
};

export const ANTHROPIC_TABLES = projectVendorModels(ANTHROPIC_MODELS);
