/**
 * The provider facts port: `AbstractAIProvider.modelLimits()` / `modelPrice()` and
 * `readStatedModelsOption()`.
 */
import { describe, expect, it } from 'vitest';

import { AbstractAIProvider } from '../abstract-ai-provider';
import { readStatedModelsOption } from '../../interfaces/model-facts';

import type { IModelPrice } from '../../context/call-cost';
import type { IAIProvider } from '../../interfaces/provider';
import type { TUniversalMessage } from '../../interfaces/messages';
import type {
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
  TStatedModels,
} from '../../interfaces/model-facts';

const TABLE_PRICE: IModelPrice = { inputPerMillion: 3, outputPerMillion: 15 };
const STATED_PRICE: IModelPrice = { inputPerMillion: 1, outputPerMillion: 2 };
const SOURCE = { verifiedAt: '2026-12-01', sourceUrl: 'https://example.test/models' };

class FactsProvider extends AbstractAIProvider {
  readonly name = 'facts';
  readonly version = '1';
  vendor = false;

  constructor(stated?: TStatedModels) {
    super(undefined, stated);
  }

  async chat(): Promise<TUniversalMessage> {
    throw new Error('not used');
  }

  protected override limitsTable(): IProviderModelLimitsTable {
    return { ...SOURCE, models: { m: { contextWindow: 1000, maxInput: 900, maxOutput: 100 } } };
  }

  protected override priceTable(): IProviderModelPriceTable {
    return { ...SOURCE, models: { m: TABLE_PRICE } };
  }

  protected override servesVendorEndpoint(): boolean {
    return this.vendor;
  }
}

describe('AbstractAIProvider model facts', () => {
  it('lets a stated window win per field over the table', () => {
    const provider = new FactsProvider({ m: { contextWindow: 500 } });
    expect(provider.modelLimits('m')).toEqual({
      contextWindow: 500,
      maxInput: 900,
      maxOutput: 100,
    });
    expect(new FactsProvider({ m: { maxInput: 950 } }).modelLimits('m')).toEqual({
      contextWindow: 1000,
      maxInput: 950,
      maxOutput: 100,
    });
  });

  it('answers the table price only while the provider serves the vendor endpoint', () => {
    const provider = new FactsProvider();
    expect(provider.modelPrice('m')).toBeUndefined();
    provider.vendor = true;
    expect(provider.modelPrice('m')).toEqual(TABLE_PRICE);
  });

  it('answers a stated price when the provider does not serve the vendor endpoint', () => {
    const provider = new FactsProvider({ m: { price: STATED_PRICE } });
    expect(provider.modelPrice('m')).toEqual(STATED_PRICE);
  });

  it('answers undefined for an unknown model', () => {
    const provider = new FactsProvider();
    provider.vendor = true;
    expect(provider.modelLimits('other')).toBeUndefined();
    expect(provider.modelPrice('other')).toBeUndefined();
  });

  it('answers nothing for a model ID that is an inherited object key', () => {
    const provider = new FactsProvider({ m: { contextWindow: 500 } });
    provider.vendor = true;
    expect(provider.modelLimits('constructor')).toBeUndefined();
    expect(provider.modelPrice('toString')).toBeUndefined();
  });

  it('keeps a provider without the port members assignable to IAIProvider', () => {
    // Compiles only while both port members are optional on the interface.
    const widen = (provider: Omit<IAIProvider, 'modelLimits' | 'modelPrice'>): IAIProvider =>
      provider;
    expect(typeof widen).toBe('function');
  });
});

describe('readStatedModelsOption', () => {
  it('returns undefined without options or models', () => {
    expect(readStatedModelsOption('p', undefined)).toBeUndefined();
    expect(readStatedModelsOption('p', {})).toBeUndefined();
  });

  it('parses valid entries', () => {
    const parsed = readStatedModelsOption('p', {
      models: {
        a: {
          contextWindow: 2000,
          maxInput: 1500,
          maxOutput: 10,
          price: {
            inputPerMillion: 1,
            outputPerMillion: 2,
            cacheReadPerMillion: 0.1,
            longPrompt: { aboveInputTokens: 200000, inputPerMillion: 2, outputPerMillion: 4 },
          },
        },
      },
    });
    expect(parsed?.['a']).toMatchObject({ contextWindow: 2000, maxInput: 1500, maxOutput: 10 });
    expect(parsed?.['a']?.price?.longPrompt?.aboveInputTokens).toBe(200000);
  });

  it('parses per-unit rates and rejects an unusable one', () => {
    const parsed = readStatedModelsOption('p', {
      models: {
        a: { price: { inputPerMillion: 1, outputPerMillion: 2, unitRates: { webSearch: 0.01 } } },
      },
    });
    expect(parsed?.['a']?.price?.unitRates).toEqual({ webSearch: 0.01 });
    expect(() =>
      readStatedModelsOption('p', {
        models: {
          a: { price: { inputPerMillion: 1, outputPerMillion: 2, unitRates: { webSearch: -1 } } },
        },
      }),
    ).toThrow('models.a.price.unitRates.webSearch must be a non-negative finite number');
  });

  it('throws on an unknown key, naming the provider and key', () => {
    expect(() => readStatedModelsOption('acme', { models: { a: { window: 1 } } })).toThrow(
      /acme.*a\.window/,
    );
  });

  it.each([0, -1, 1.5])('throws on a window of %s', (value) => {
    expect(() =>
      readStatedModelsOption('acme', { models: { a: { contextWindow: value } } }),
    ).toThrow(/acme.*a\.contextWindow/);
  });

  it('throws on a malformed price', () => {
    expect(() =>
      readStatedModelsOption('acme', { models: { a: { price: { inputPerMillion: 1 } } } }),
    ).toThrow(/acme.*a\.price\.outputPerMillion/);
    expect(() =>
      readStatedModelsOption('acme', {
        models: { a: { price: { inputPerMillion: -1, outputPerMillion: 1 } } },
      }),
    ).toThrow(/acme.*a\.price\.inputPerMillion/);
  });
});
