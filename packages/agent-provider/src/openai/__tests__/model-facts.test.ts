import OpenAI from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../provider';

const VENDOR = 'https://api.openai.com/v1';

function client(baseURL: string): OpenAI {
  return new OpenAI({ apiKey: 'test-key', baseURL, maxRetries: 0 });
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

  it('prices the default tier', () => {
    const provider = new OpenAIProvider({
      client: client(VENDOR),
      extraBody: { service_tier: 'default' },
    });
    expect(provider.modelPrice('gpt-4o')).toBeDefined();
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
