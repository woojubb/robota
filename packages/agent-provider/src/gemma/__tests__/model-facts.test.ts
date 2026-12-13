import { describe, expect, it, vi } from 'vitest';

import {
  createGemmaProviderDefinition,
  DEFAULT_GEMMA_PROVIDER_MODEL,
  GemmaProvider,
} from '../index';

import type OpenAI from 'openai';

function injected(): OpenAI {
  return { chat: { completions: { create: vi.fn() } } } as never;
}

describe('Gemma model facts', () => {
  it('answers only what options.models states', () => {
    const provider = new GemmaProvider({
      client: injected(),
      models: { 'local-model': { contextWindow: 8_192 } },
    });
    expect(provider.modelLimits('local-model')).toEqual({ contextWindow: 8_192 });
    expect(provider.modelLimits(DEFAULT_GEMMA_PROVIDER_MODEL)).toBeUndefined();
    expect(provider.modelPrice('local-model')).toBeUndefined();
  });

  it('answers nothing without a statement', () => {
    expect(new GemmaProvider({ client: injected() }).modelLimits('any')).toBeUndefined();
  });

  it('passes options.models from the definition and offers no model catalog', () => {
    const definition = createGemmaProviderDefinition();
    expect(definition.modelCatalog).toBeUndefined();
    const provider = definition.createProvider({
      name: 'gemma',
      model: 'local-model',
      options: { models: { 'local-model': { contextWindow: 4_096 } } },
    });
    expect(provider.modelLimits?.('local-model')).toEqual({ contextWindow: 4_096 });
  });
});
