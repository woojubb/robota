import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import type { GenerateContentResponse } from '@google/genai';
import type { TUniversalMessage } from '@robota-sdk/agent-core';

import { GeminiProvider } from './provider';
import { convertFromGeminiResponse } from './message-converter';
import { mapGeminiUsageMetadata } from './usage';

const generateContentMock = vi.fn();
const generateContentStreamMock = vi.fn();

vi.mock('@google/genai', () => {
  class GoogleGenAI {
    public readonly models = {
      generateContent: generateContentMock,
      generateContentStream: generateContentStreamMock,
    };

    public constructor(_options: { apiKey: string }) {}
  }
  return { GoogleGenAI, Type: {} };
});

const inputMessages: TUniversalMessage[] = [
  { id: 'msg-1', state: 'complete' as const, role: 'user', content: 'hi', timestamp: new Date() },
];

function responseWith(usageMetadata: Record<string, number>): GenerateContentResponse {
  return {
    candidates: [{ content: { parts: [{ text: 'answer' }] } }],
    usageMetadata,
  } as unknown as GenerateContentResponse;
}

describe('mapGeminiUsageMetadata', () => {
  it('counts thought tokens as output so the parts add up to the reported total', () => {
    expect(
      mapGeminiUsageMetadata({
        promptTokenCount: 100,
        candidatesTokenCount: 20,
        thoughtsTokenCount: 80,
        totalTokenCount: 200,
      }),
    ).toEqual({
      promptTokens: 100,
      completionTokens: 100,
      totalTokens: 200,
      usageProvenance: 'complete',
    });
  });

  it('adds tool-use prompt tokens to the prompt and reports cached content as the cache read', () => {
    expect(
      mapGeminiUsageMetadata({
        promptTokenCount: 100,
        toolUsePromptTokenCount: 50,
        cachedContentTokenCount: 120,
        candidatesTokenCount: 10,
        totalTokenCount: 160,
      }),
    ).toEqual({
      promptTokens: 150,
      completionTokens: 10,
      totalTokens: 160,
      usageProvenance: 'complete',
      cacheReadTokens: 120,
    });
  });

  it('marks usage partial when the total disagrees with the parts', () => {
    expect(
      mapGeminiUsageMetadata({
        promptTokenCount: 100,
        candidatesTokenCount: 20,
        totalTokenCount: 125,
      }),
    ).toMatchObject({ usageProvenance: 'partial', totalTokens: 125 });
  });

  it('ignores a cached count outside [0, prompt] and reports nothing without the base counts', () => {
    const base = { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 };
    expect(mapGeminiUsageMetadata({ ...base, cachedContentTokenCount: 11 })).not.toHaveProperty(
      'cacheReadTokens',
    );
    expect(mapGeminiUsageMetadata({ ...base, cachedContentTokenCount: -1 })).not.toHaveProperty(
      'cacheReadTokens',
    );
    expect(mapGeminiUsageMetadata({ promptTokenCount: 10 })).toBeUndefined();
    expect(mapGeminiUsageMetadata(undefined)).toBeUndefined();
  });
});

describe('Gemini usage reaches core verified usage', () => {
  beforeEach(() => {
    generateContentMock.mockReset();
    generateContentStreamMock.mockReset();
  });

  it('prices a thinking response: its usage is verified instead of rejected', () => {
    const message = convertFromGeminiResponse(
      responseWith({
        promptTokenCount: 100,
        candidatesTokenCount: 20,
        thoughtsTokenCount: 80,
        totalTokenCount: 200,
      }),
    );
    expect(verifiedProviderCallUsage(message)).toEqual({
      provenance: 'complete',
      promptTokens: 100,
      completionTokens: 100,
      totalTokens: 200,
    });
  });

  it('carries cached prompt tokens as the verified cache read', () => {
    const message = convertFromGeminiResponse(
      responseWith({
        promptTokenCount: 1000,
        cachedContentTokenCount: 800,
        candidatesTokenCount: 10,
        totalTokenCount: 1010,
      }),
    );
    expect(verifiedProviderCallUsage(message)).toMatchObject({
      provenance: 'complete',
      cacheReadTokens: 800,
    });
  });

  it('does not attest usage whose total disagrees with its parts', () => {
    const message = convertFromGeminiResponse(
      responseWith({ promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 125 }),
    );
    expect(verifiedProviderCallUsage(message)).toEqual({ provenance: 'partial' });
  });

  it('maps a usage-only stream chunk the same way', async () => {
    generateContentStreamMock.mockResolvedValue(
      (async function* () {
        yield {
          usageMetadata: {
            promptTokenCount: 100,
            cachedContentTokenCount: 60,
            candidatesTokenCount: 20,
            thoughtsTokenCount: 80,
            totalTokenCount: 200,
          },
        };
      })(),
    );
    const provider = new GeminiProvider({ apiKey: 'test-key' });
    const chunks: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream(inputMessages, { model: 'gemini-pro' })) {
      chunks.push(chunk);
    }
    expect(chunks.map((chunk) => verifiedProviderCallUsage(chunk))).toContainEqual({
      provenance: 'complete',
      promptTokens: 100,
      completionTokens: 100,
      totalTokens: 200,
      cacheReadTokens: 60,
    });
  });
});
