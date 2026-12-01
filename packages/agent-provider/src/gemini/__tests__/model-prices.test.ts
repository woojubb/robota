import { describe, expect, it, vi } from 'vitest';

vi.mock('@google/genai', () => {
  class GoogleGenAI {
    public constructor(_options: { apiKey: string }) {}
  }
  return { GoogleGenAI, Type: {} };
});

// A fresh module graph per case starts core's price registry empty.
describe('Gemini model prices', () => {
  it('core alone has no price for a Gemini model', async () => {
    vi.resetModules();
    const core = await import('@robota-sdk/agent-core');
    expect(core.lookupModelPrice('gemini-3-flash-preview')).toBeUndefined();
  });

  it('constructing the provider registers the prices', async () => {
    vi.resetModules();
    const { GeminiProvider } = await import('../provider.js');
    const core = await import('@robota-sdk/agent-core');
    new GeminiProvider({ apiKey: 'test-key' });
    expect(core.lookupModelPrice('gemini-3-flash-preview')).toMatchObject({
      inputPerMillion: 0.5,
      outputPerMillion: 3,
    });
  });

  it('creating the definition registers the prices', async () => {
    vi.resetModules();
    const { createGeminiProviderDefinition } = await import('../provider-definition.js');
    const core = await import('@robota-sdk/agent-core');
    createGeminiProviderDefinition();
    expect(core.lookupModelPrice('gemini-3-flash-preview')).toBeDefined();
  });

  it('declares the cached-content rate and prices a cached call with it', async () => {
    vi.resetModules();
    const { registerGeminiModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerGeminiModelPrices();
    const price = core.lookupModelPrice('gemini-3-flash-preview');
    expect(price).toMatchObject({ cacheReadPerMillion: 0.05 });
    expect(price).not.toHaveProperty('cacheWritePerMillion');
    expect(
      core.calculateModelCost('gemini-3-flash-preview', 1_000, 100, { cacheReadTokens: 800 }),
    ).toBeCloseTo((200 * 0.5 + 800 * 0.05 + 100 * 3) / 1_000_000, 10);
  });

  it('does not carry retired models', async () => {
    vi.resetModules();
    const { registerGeminiModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerGeminiModelPrices();
    for (const model of ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-2.5-flash']) {
      expect(core.lookupModelPrice(model)).toBeUndefined();
    }
  });
});
