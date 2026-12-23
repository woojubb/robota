import OpenAI from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../provider';

import type { IModelRates, TModelEffort } from '@robota-sdk/agent-core';

const VENDOR = 'https://api.openai.com/v1';

function client(baseURL: string): OpenAI {
  return new OpenAI({ apiKey: 'test-key', baseURL, maxRetries: 0 });
}

/** Input, cached input (null where none is listed), output and, where listed, the cache write rate. */
type TRates = readonly [number, number | null, number, number?];

interface IPublishedFacts {
  readonly ids: readonly string[];
  readonly window: number;
  readonly maxInput?: number;
  readonly price: TRates;
  readonly longPrice?: TRates;
  readonly efforts?: readonly TModelEffort[];
  readonly defaultEffort?: TModelEffort;
}

const LOW_TO_MAX = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const NONE_TO_MAX = ['none', ...LOW_TO_MAX] as const;
const NONE_TO_XHIGH = ['none', 'low', 'medium', 'high', 'xhigh'] as const;
const MEDIUM_TO_XHIGH = ['medium', 'high', 'xhigh'] as const;

const PUBLISHED: readonly IPublishedFacts[] = [
  {
    ids: ['gpt-6.3-astra'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [8, 0.4, 40, 10],
    longPrice: [16, 0.8, 60, 20],
    efforts: LOW_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-6.2-sol'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [2, 0.1, 10, 2.5],
    longPrice: [4, 0.2, 15, 5],
    efforts: LOW_TO_MAX,
  },
  {
    ids: ['gpt-6.2-astra'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [8, 0.4, 40, 10],
    longPrice: [16, 0.8, 60, 20],
  },
  {
    ids: ['gpt-6.1-sol'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [2, 0.1, 10, 2.5],
    longPrice: [4, 0.2, 15, 5],
    efforts: LOW_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-6.1-terra'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [1, 0.05, 5, 1.25],
    longPrice: [2, 0.1, 7.5, 2.5],
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-6-astra'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [10, 1, 50, 12.5],
    longPrice: [20, 2, 75, 25],
    efforts: LOW_TO_MAX,
  },
  {
    ids: ['gpt-6-sol'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [2, 0.2, 10, 2.5],
    longPrice: [4, 0.4, 15, 5],
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-6-luna'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [0.1, 0.01, 0.5, 0.125],
    longPrice: [0.2, 0.02, 0.75, 0.25],
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-5.6-sol'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [5, 0.5, 30, 6.25],
    longPrice: [10, 1, 45, 12.5],
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-5.6-terra'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [2, 0.2, 12, 2.5],
    longPrice: [4, 0.4, 18, 5],
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-5.6-luna'],
    window: 1_050_000,
    maxInput: 922_000,
    price: [0.2, 0.02, 1.2, 0.25],
    longPrice: [0.4, 0.04, 1.8, 0.5],
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-5.5', 'gpt-5.5-2026-04-23'],
    window: 1_050_000,
    price: [5, 0.5, 30],
    longPrice: [10, 1, 45],
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-5.5-pro', 'gpt-5.5-pro-2026-04-23'],
    window: 1_050_000,
    price: [30, null, 180],
    longPrice: [60, null, 270],
    efforts: MEDIUM_TO_XHIGH,
    defaultEffort: 'high',
  },
  {
    ids: ['gpt-5.4', 'gpt-5.4-2026-03-05'],
    window: 1_050_000,
    price: [2.5, 0.25, 15],
    longPrice: [5, 0.5, 22.5],
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'none',
  },
  {
    ids: ['gpt-5.4-pro', 'gpt-5.4-pro-2026-03-05'],
    window: 1_050_000,
    price: [30, null, 180],
    longPrice: [60, null, 270],
    efforts: MEDIUM_TO_XHIGH,
    defaultEffort: 'medium',
  },
  {
    ids: ['gpt-5.4-mini', 'gpt-5.4-mini-2026-03-17'],
    window: 400_000,
    maxInput: 272_000,
    price: [0.75, 0.075, 4.5],
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'none',
  },
  {
    ids: ['gpt-5.4-nano', 'gpt-5.4-nano-2026-03-17'],
    window: 400_000,
    maxInput: 272_000,
    price: [0.2, 0.02, 1.25],
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'none',
  },
  {
    ids: ['gpt-5.3-codex'],
    window: 400_000,
    maxInput: 272_000,
    price: [1.75, 0.175, 14],
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    ids: ['gpt-5.2', 'gpt-5.2-2025-12-11'],
    window: 400_000,
    price: [1.75, 0.175, 14],
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'none',
  },
  {
    ids: ['gpt-5.2-pro', 'gpt-5.2-pro-2025-12-11'],
    window: 400_000,
    price: [21, null, 168],
    efforts: MEDIUM_TO_XHIGH,
  },
  {
    ids: ['gpt-5.1', 'gpt-5.1-2025-11-13'],
    window: 400_000,
    price: [1.25, 0.125, 10],
    efforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'none',
  },
];

function ratesOf([input, cacheRead, output, cacheWrite]: TRates): IModelRates {
  return {
    inputPerMillion: input,
    outputPerMillion: output,
    ...(cacheRead !== null && { cacheReadPerMillion: cacheRead }),
    ...(cacheWrite !== undefined && { cacheWritePerMillion: cacheWrite }),
  };
}

describe('OpenAI model facts', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('answers limits and price on the vendor endpoint, for a row and for a snapshot', () => {
    const provider = new OpenAIProvider({ client: client(VENDOR) });
    expect(provider.modelLimits('gpt-4.1')).toEqual({
      contextWindow: 1_047_576,
      maxOutput: 32_768,
    });
    expect(provider.modelPrice('gpt-4o')).toEqual({
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 1.25,
      unitRates: { webSearchCall: 0.01 },
    });
    for (const [snapshot, row] of [
      ['gpt-4o-2024-11-20', 'gpt-4o'],
      ['gpt-5.1-2025-11-13', 'gpt-5.1'],
      ['o3-2025-04-16', 'o3'],
    ] as const) {
      expect(provider.modelLimits(snapshot)).toEqual(provider.modelLimits(row));
      expect(provider.modelPrice(snapshot)).toEqual(provider.modelPrice(row));
    }
  });

  it.each(PUBLISHED.flatMap(({ ids, ...facts }) => ids.map((id) => ({ id, ...facts }))))(
    'states exactly what the vendor publishes for $id',
    ({ id, window, maxInput, price, longPrice, efforts, defaultEffort }) => {
      const provider = new OpenAIProvider({ client: client(VENDOR) });
      expect(provider.modelLimits(id)).toStrictEqual({
        contextWindow: window,
        ...(maxInput !== undefined && { maxInput }),
        maxOutput: 128_000,
      });
      expect(provider.modelPrice(id)).toStrictEqual({
        ...ratesOf(price),
        unitRates: { webSearchCall: 0.01 },
        ...(longPrice && { longPrompt: { aboveInputTokens: 272_000, ...ratesOf(longPrice) } }),
      });
      expect(provider.effortTable()?.models[id]).toStrictEqual(
        efforts && {
          supportedEfforts: efforts,
          ...(defaultEffort !== undefined && { defaultEffort }),
          nativeControlId: 'responses.reasoning.effort',
        },
      );
    },
  );

  it('answers limits but no price at another base URL, and none for an unlisted model', () => {
    const provider = new OpenAIProvider({ client: client('https://gateway.test/v1') });
    expect(provider.modelLimits('gpt-4o')?.maxOutput).toBe(16_384);
    expect(provider.modelPrice('gpt-4o')).toBeUndefined();
    expect(
      new OpenAIProvider({ client: client(VENDOR) }).modelPrice('gpt-9-unlisted'),
    ).toBeUndefined();
  });

  it('answers no price when the SDK reads a gateway from the environment', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://gateway.test/v1');
    expect(new OpenAIProvider({ apiKey: 'test-key' }).modelPrice('gpt-4o')).toBeUndefined();
  });

  it.each(['flex', 'priority', 'auto', 'scale'])(
    'answers no table price when the %s service tier is selected',
    (tier) => {
      const provider = new OpenAIProvider({
        client: client(VENDOR),
        extraBody: { service_tier: tier },
      });
      expect(provider.modelPrice('gpt-4o')).toBeUndefined();
      expect(provider.modelLimits('gpt-4o')).toBeDefined();
    },
  );

  it('prices the default tier and the default cache lifetime', () => {
    const provider = new OpenAIProvider({
      client: client(VENDOR),
      extraBody: { service_tier: 'default', prompt_cache_options: { ttl: '30m' } },
    });
    expect(provider.modelPrice('gpt-4o')).toBeDefined();
  });

  it('answers no table price when a longer cache lifetime is selected, whose writes cost more', () => {
    const provider = new OpenAIProvider({
      client: client(VENDOR),
      extraBody: { prompt_cache_options: { ttl: '12h' } },
    });
    expect(provider.modelPrice('gpt-6-luna')).toBeUndefined();
  });

  it('keeps the effort table on the Responses surface at the vendor endpoint only', () => {
    expect(
      new OpenAIProvider({ client: client(VENDOR), apiSurface: 'responses' }).effortTable(),
    ).toBeDefined();
    expect(
      new OpenAIProvider({ client: client(VENDOR), apiSurface: 'chat-completions' }).effortTable(),
    ).toBeUndefined();
    expect(
      new OpenAIProvider({
        client: client('https://gateway.test/v1'),
        apiSurface: 'responses',
      }).effortTable(),
    ).toBeUndefined();
  });

  it('lets a stated entry win per member', () => {
    const provider = new OpenAIProvider({
      client: client(VENDOR),
      models: {
        'gpt-4o': { maxOutput: 1_000, price: { inputPerMillion: 1, outputPerMillion: 2 } },
        'my-model': { contextWindow: 5_000 },
      },
    });
    expect(provider.modelLimits('gpt-4o')).toEqual({ contextWindow: 128_000, maxOutput: 1_000 });
    expect(provider.modelPrice('gpt-4o')).toEqual({ inputPerMillion: 1, outputPerMillion: 2 });
    expect(provider.modelLimits('my-model')).toEqual({ contextWindow: 5_000 });
  });

  it('lets a stated price win behind a gateway', () => {
    const provider = new OpenAIProvider({
      client: client('https://gateway.test/v1'),
      models: { 'gpt-4o': { price: { inputPerMillion: 1, outputPerMillion: 2 } } },
    });
    expect(provider.modelPrice('gpt-4o')).toEqual({ inputPerMillion: 1, outputPerMillion: 2 });
  });
});
