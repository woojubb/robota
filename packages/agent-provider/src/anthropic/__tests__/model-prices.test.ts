import { describe, expect, it, vi } from 'vitest';

/**
 * Each case uses a fresh module graph so core's price registry starts empty; a registration that
 * only happened as a side effect of an earlier import could not be told apart from a real one.
 */
const CLIENT = {} as never;

describe('Anthropic model prices', () => {
  it('core alone has no price for a Claude model', async () => {
    vi.resetModules();
    const core = await import('@robota-sdk/agent-core');
    expect(core.lookupModelPrice('claude-sonnet-4-5')).toBeUndefined();
  });

  it('constructing the provider registers the prices', async () => {
    vi.resetModules();
    const { AnthropicProvider } = await import('../provider.js');
    const core = await import('@robota-sdk/agent-core');
    new AnthropicProvider({ client: CLIENT });
    expect(core.lookupModelPrice('claude-sonnet-4-5')).toMatchObject({
      inputPerMillion: 3,
      outputPerMillion: 15,
    });
  });

  it('creating the definition registers the prices', async () => {
    vi.resetModules();
    const { createAnthropicProviderDefinition } = await import('../provider-definition.js');
    const core = await import('@robota-sdk/agent-core');
    createAnthropicProviderDefinition();
    expect(core.lookupModelPrice('claude-sonnet-4-5')).toBeDefined();
  });

  it('does not borrow a family price for an unregistered Claude model', async () => {
    vi.resetModules();
    const { registerAnthropicModelPrices } = await import('../model-prices.js');
    const core = await import('@robota-sdk/agent-core');
    registerAnthropicModelPrices();
    for (const model of ['claude-sonnet-99-99', 'claude-opus-6', 'anthropic/claude-haiku-5.5']) {
      expect(core.lookupModelPrice(model)).toBeUndefined();
      expect(core.calculateModelCost(model, 1_591, 117)).toBeUndefined();
    }
  });

  describe('registered table', () => {
    it.each([
      ['claude-fable-5-2', 8, 40],
      ['claude-fable-5-1', 10, 50],
      ['claude-fable-5', 10, 50],
      ['claude-opus-5-5', 4, 20],
      ['claude-opus-5', 5, 25],
      ['claude-opus-4-8', 5, 25],
      ['claude-opus-4-7', 5, 25],
      ['claude-opus-4-6', 5, 25],
      ['claude-opus-4-5', 5, 25],
      ['claude-opus-4-5-20251101', 5, 25],
      ['claude-sonnet-5-5', 2, 10],
      ['claude-sonnet-5', 2, 10],
      ['claude-sonnet-4-6', 3, 15],
      ['claude-sonnet-4-5', 3, 15],
      ['claude-sonnet-4-5-20250929', 3, 15],
      ['claude-haiku-4-5', 1, 5],
      ['claude-haiku-4-5-20251001', 1, 5],
    ])('prices %s at %d / %d per million', async (model, input, output) => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      expect(core.lookupModelPrice(model)).toMatchObject({
        inputPerMillion: input,
        outputPerMillion: output,
      });
    });

    it.each([
      ['claude-fable-5-2', 0.2, 10],
      ['claude-fable-5-1', 0.25, 12.5],
      ['claude-fable-5', 1, 12.5],
      ['claude-opus-5-5', 0.2, 5],
      ['claude-opus-5', 0.5, 6.25],
      ['claude-opus-4-8', 0.5, 6.25],
      ['claude-opus-4-7', 0.5, 6.25],
      ['claude-opus-4-6', 0.5, 6.25],
      ['claude-opus-4-5', 0.5, 6.25],
      ['claude-opus-4-5-20251101', 0.5, 6.25],
      ['claude-sonnet-5-5', 0.1, 2.5],
      ['claude-sonnet-5', 0.2, 2.5],
      ['claude-sonnet-4-6', 0.3, 3.75],
      ['claude-sonnet-4-5', 0.3, 3.75],
      ['claude-sonnet-4-5-20250929', 0.3, 3.75],
      ['claude-haiku-4-5', 0.1, 1.25],
      ['claude-haiku-4-5-20251001', 0.1, 1.25],
    ])('declares %s cache rates: read %d, write %d per million', async (model, read, write) => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      expect(core.lookupModelPrice(model)).toMatchObject({
        cacheReadPerMillion: read,
        cacheWritePerMillion: write,
      });
    });

    it('prices a cached call at the cache rates', async () => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      // 1,000 prompt tokens: 100 uncached, 800 read from the cache, 100 written to it.
      expect(
        core.calculateModelCost('claude-sonnet-4-5', 1_000, 200, {
          cacheReadTokens: 800,
          cacheWriteTokens: 100,
        }),
      ).toBeCloseTo((100 * 3 + 800 * 0.3 + 100 * 3.75 + 200 * 15) / 1_000_000, 10);
    });

    it('prices Claude 5 models at their registered rates', async () => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      expect(core.calculateModelCost('claude-opus-5-5', 1_000_000, 1_000_000)).toBeCloseTo(24, 8);
      expect(core.calculateModelCost('claude-sonnet-5-5', 1_000_000, 1_000_000)).toBeCloseTo(12, 8);
    });

    it('keeps Haiku 5.5 base rates at the prompt-length boundary', async () => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      expect(core.calculateModelCost('claude-haiku-5-5', 100_000, 10_000)).toBeCloseTo(
        (100_000 / 1_000_000) * 0.1 + (10_000 / 1_000_000) * 0.5,
        8,
      );
      expect(core.estimateBlendedCostPer1000('claude-haiku-5-5')).toBeCloseTo(
        (0.1 + 0.5) / 2 / 1000,
        10,
      );
    });

    it('prices Haiku 5.5 at the long-prompt rates above the boundary', async () => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      expect(core.calculateModelCost('claude-haiku-5-5', 100_001, 10_000)).toBeCloseTo(
        (100_001 / 1_000_000) * 0.5 + (10_000 / 1_000_000) * 2.5,
        8,
      );
    });

    it('prices a cached Haiku 5.5 call at the base or the long-prompt cache rates', async () => {
      vi.resetModules();
      const { registerAnthropicModelPrices } = await import('../model-prices.js');
      const core = await import('@robota-sdk/agent-core');
      registerAnthropicModelPrices();
      expect(
        core.calculateModelCost('claude-haiku-5-5', 100_000, 1_000, {
          cacheReadTokens: 80_000,
          cacheWriteTokens: 10_000,
        }),
      ).toBeCloseTo((10_000 * 0.1 + 80_000 * 0.01 + 10_000 * 0.125 + 1_000 * 0.5) / 1_000_000, 10);
      expect(
        core.calculateModelCost('claude-haiku-5-5', 200_000, 1_000, {
          cacheReadTokens: 150_000,
          cacheWriteTokens: 20_000,
        }),
      ).toBeCloseTo((30_000 * 0.5 + 150_000 * 0.05 + 20_000 * 0.625 + 1_000 * 2.5) / 1_000_000, 10);
    });
  });
});
