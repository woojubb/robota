import { describe, expect, it, vi } from 'vitest';

// A fresh module graph per case starts core's price registry empty.
const CLIENT = {} as never;

describe('OpenAI model prices', () => {
  it('core alone has no price for an OpenAI model', async () => {
    vi.resetModules();
    const core = await import('@robota-sdk/agent-core');
    expect(core.lookupModelPrice('gpt-4o')).toBeUndefined();
  });

  it('constructing the provider registers the prices', async () => {
    vi.resetModules();
    const { OpenAIProvider } = await import('../provider.js');
    const core = await import('@robota-sdk/agent-core');
    new OpenAIProvider({ client: CLIENT });
    expect(core.lookupModelPrice('gpt-4o')).toMatchObject({
      inputPerMillion: 2.5,
      outputPerMillion: 10,
    });
  });

  it('creating the definition registers the prices', async () => {
    vi.resetModules();
    const { createOpenAIProviderDefinition } = await import('../provider-definition.js');
    const core = await import('@robota-sdk/agent-core');
    createOpenAIProviderDefinition();
    expect(core.lookupModelPrice('gpt-4o')).toBeDefined();
  });

  it.each([
    ['gpt-5.1', 1.25, 10],
    ['gpt-4.1', 2, 8],
    ['gpt-4.1-mini', 0.4, 1.6],
    ['gpt-4o', 2.5, 10],
    ['gpt-4o-mini', 0.15, 0.6],
    ['o3', 2, 8],
  ])('prices %s at %d / %d per million', async (model, input, output) => {
    vi.resetModules();
    const { registerOpenAIModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerOpenAIModelPrices();
    expect(core.lookupModelPrice(model)).toMatchObject({
      inputPerMillion: input,
      outputPerMillion: output,
    });
  });

  it.each([
    ['gpt-5.1', 0.125],
    ['gpt-4.1', 0.5],
    ['gpt-4.1-mini', 0.1],
    ['gpt-4o', 1.25],
    ['gpt-4o-mini', 0.075],
    ['o3', 0.5],
  ])('declares %s cached-input rate %d and no cache write rate', async (model, read) => {
    vi.resetModules();
    const { registerOpenAIModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerOpenAIModelPrices();
    const price = core.lookupModelPrice(model);
    expect(price).toMatchObject({ cacheReadPerMillion: read });
    expect(price).not.toHaveProperty('cacheWritePerMillion');
  });

  it('prices a cached call at the cached-input rate', async () => {
    vi.resetModules();
    const { registerOpenAIModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerOpenAIModelPrices();
    expect(core.calculateModelCost('gpt-4o', 1_000, 100, { cacheReadTokens: 600 })).toBeCloseTo(
      (400 * 2.5 + 600 * 1.25 + 100 * 10) / 1_000_000,
      10,
    );
  });

  it('does not borrow a family price for an unlisted model', async () => {
    vi.resetModules();
    const { registerOpenAIModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerOpenAIModelPrices();
    for (const model of ['gpt-4-turbo', 'o1', 'o3-mini']) {
      expect(core.lookupModelPrice(model)).toBeUndefined();
    }
  });
});
