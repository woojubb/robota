import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiProvider } from '../provider';

import type { IExecutor } from '@robota-sdk/agent-core';

describe('Gemini model facts', () => {
  beforeEach(() => {
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', undefined);
    vi.stubEnv('GOOGLE_VERTEX_BASE_URL', undefined);
    vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
    vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('answers limits and price on the verified endpoint', () => {
    const provider = new GeminiProvider({ apiKey: 'test-key' });
    expect(provider.modelLimits('gemini-3-flash-preview')).toEqual({
      contextWindow: 1_048_576,
      maxOutput: 65_536,
    });
    expect(provider.modelPrice('gemini-3-flash-preview')).toEqual({
      inputPerMillion: 0.5,
      outputPerMillion: 3,
      cacheReadPerMillion: 0.05,
    });
  });

  it('prices Gemini 3.1 Pro Preview with its long-prompt tier', () => {
    expect(new GeminiProvider({ apiKey: 'test-key' }).modelPrice('gemini-3.1-pro-preview')).toEqual(
      {
        inputPerMillion: 2,
        outputPerMillion: 12,
        cacheReadPerMillion: 0.2,
        longPrompt: {
          aboveInputTokens: 200_000,
          inputPerMillion: 4,
          outputPerMillion: 18,
          cacheReadPerMillion: 0.4,
        },
      },
    );
  });

  it('answers limits but no price off the verified endpoint', () => {
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://gateway.test');
    const provider = new GeminiProvider({ apiKey: 'test-key' });
    expect(provider.modelLimits('gemini-3-flash-preview')?.maxOutput).toBe(65_536);
    expect(provider.modelPrice('gemini-3-flash-preview')).toBeUndefined();
    expect(provider.effortTable()).toBeUndefined();
  });

  it('answers no price behind an executor', () => {
    const executor = { execute: vi.fn(), executeStream: vi.fn() } as unknown as IExecutor;
    expect(
      new GeminiProvider({ apiKey: 'test-key', executor }).modelPrice('gemini-3-flash-preview'),
    ).toBeUndefined();
  });

  it('knows no limits or price for an unlisted model, including the retired 2.5 Flash', () => {
    const provider = new GeminiProvider({ apiKey: 'test-key' });
    for (const model of ['gemini-2.5-flash', 'gemini-future-9']) {
      expect(provider.modelLimits(model)).toBeUndefined();
      expect(provider.modelPrice(model)).toBeUndefined();
    }
  });

  it('lets a stated entry win per member', () => {
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      models: {
        'gemini-3-flash-preview': {
          maxOutput: 1_000,
          price: { inputPerMillion: 1, outputPerMillion: 2 },
        },
        'gemini-future-9': { contextWindow: 9_000 },
      },
    });
    expect(provider.modelLimits('gemini-3-flash-preview')).toEqual({
      contextWindow: 1_048_576,
      maxOutput: 1_000,
    });
    expect(provider.modelPrice('gemini-3-flash-preview')).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 2,
    });
    expect(provider.modelLimits('gemini-future-9')).toEqual({ contextWindow: 9_000 });
  });
});
