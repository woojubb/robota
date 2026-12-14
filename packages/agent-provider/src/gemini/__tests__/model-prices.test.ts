import { describe, expect, it, vi } from 'vitest';

const generateContent = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => {
  class GoogleGenAI {
    models = { generateContent };
    public constructor(_options: { apiKey: string }) {}
  }
  return { GoogleGenAI, Type: {} };
});

import { estimateCallCost, readCallUsage } from '@robota-sdk/agent-core';

import { GEMINI_TABLES } from '../models.js';

const TABLE = GEMINI_TABLES.price?.models ?? {};
const lookup = (id: string) => (Object.hasOwn(TABLE, id) ? TABLE[id] : undefined);

describe('Gemini model prices', () => {
  it('declares the cached-content rate and prices a cached call with it', () => {
    const price = lookup('gemini-3-flash-preview');
    expect(price).toMatchObject({ cacheReadPerMillion: 0.05 });
    expect(price).not.toHaveProperty('cacheWritePerMillion');
    expect(
      estimateCallCost(
        price,
        readCallUsage({
          promptTokens: 1_000,
          completionTokens: 100,
          totalTokens: 1_100,
          cacheReadTokens: 800,
        }),
      ),
    ).toEqual({ status: 'estimated', amountMicroUsd: 440 });
  });

  it.each([
    ['gemini-3-flash-preview', 'request-alias'],
    [undefined, 'gemini-3-flash-preview'],
  ])(
    'prices a Gemini reply from model version %s with request model %s',
    async (reported, requested) => {
      vi.resetModules();
      const { GeminiProvider } = await import('../provider.js');
      const core = await import('@robota-sdk/agent-core');
      generateContent.mockResolvedValueOnce({
        modelVersion: reported,
        candidates: [{ content: { parts: [{ text: 'generated title' }] } }],
        usageMetadata: {
          promptTokenCount: 1000,
          cachedContentTokenCount: 800,
          candidatesTokenCount: 100,
          totalTokenCount: 1100,
        },
      });
      const provider = new GeminiProvider({ apiKey: 'test-key', defaultModel: requested });
      const statements: import('@robota-sdk/agent-core').IProviderCallStatement[] = [];
      const response = await provider.chat([core.createUserMessage('Make a title')], {
        onSettlement: (statement) => statements.push(statement),
      });
      expect(response.metadata?.['model']).toBe('gemini-3-flash-preview');
      expect(statements).toHaveLength(1);
      expect(statements[0]?.usage).toMatchObject({
        promptTokens: 1000,
        completionTokens: 100,
        cacheReadTokens: 800,
      });
      // The mocked client has no verifiable endpoint, so the call states no cost; the table row
      // still prices the usage the call stated.
      expect(
        estimateCallCost(lookup('gemini-3-flash-preview'), readCallUsage(statements[0]!.usage)),
      ).toEqual({
        status: 'estimated',
        amountMicroUsd: 440,
      });
    },
  );

  it('does not carry retired models', () => {
    for (const model of ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-2.5-flash']) {
      expect(lookup(model)).toBeUndefined();
    }
  });
});
