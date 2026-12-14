import { projectVendorModels } from '../model-rows.js';

import type { IModelRow, IVendorModels } from '../model-rows.js';
import type { IModelEffortCapability, IModelLimits, IModelPrice } from '@robota-sdk/agent-core';

const PREVIEW_LIMITS: IModelLimits = { contextWindow: 1_048_576, maxOutput: 65_536 };

/**
 * Gemini 2.5 exposes a numeric `thinkingBudget`; this adapter deliberately does not invent an
 * ordinal-to-budget conversion, so only models with a verified `thinkingLevel` have effort here.
 */
function thinkingLevels(
  supportedEfforts: IModelEffortCapability['supportedEfforts'],
): IModelEffortCapability {
  return {
    supportedEfforts,
    defaultEffort: 'high',
    nativeControlId: 'thinkingConfig.thinkingLevel',
  };
}

/**
 * Paid-tier list prices for text, image and video input, USD per million tokens; explicit-cache storage is billed per hour, so it is not a price here.
 * No per-search rate is stated: the reply does not report the billed search count (uncited queries are billed too), so a call that searched has no estimate.
 */
function price(
  inputPerMillion: number,
  cacheReadPerMillion: number,
  outputPerMillion: number,
): IModelPrice {
  return { inputPerMillion, outputPerMillion, cacheReadPerMillion };
}

const ROWS: Readonly<Record<string, IModelRow>> = {
  'gemini-3-flash-preview': {
    displayName: 'Gemini 3 Flash Preview',
    lifecycle: 'preview',
    limits: PREVIEW_LIMITS,
    price: price(0.5, 0.05, 3),
    effort: thinkingLevels(['minimal', 'low', 'medium', 'high']),
  },
  'gemini-3.1-pro-preview': {
    displayName: 'Gemini 3.1 Pro Preview',
    lifecycle: 'preview',
    limits: PREVIEW_LIMITS,
    price: {
      ...price(2, 0.2, 12),
      longPrompt: { aboveInputTokens: 200_000, ...price(4, 0.4, 18) },
    },
    effort: thinkingLevels(['low', 'medium', 'high']),
  },
};

/** Gemini's model facts, one dated row per model; every table the adapter reads is projected from it. */
export const GEMINI_MODELS: IVendorModels = {
  sources: {
    models: { verifiedAt: '2026-12-14', sourceUrl: 'https://ai.google.dev/gemini-api/docs/models' },
    limits: { verifiedAt: '2026-12-14', sourceUrl: 'https://ai.google.dev/gemini-api/docs/models' },
    price: { verifiedAt: '2026-12-14', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
    effort: {
      verifiedAt: '2026-12-02',
      sourceUrl: 'https://ai.google.dev/gemini-api/docs/thinking',
    },
  },
  rows: ROWS,
};

export const GEMINI_TABLES = projectVendorModels(GEMINI_MODELS);
