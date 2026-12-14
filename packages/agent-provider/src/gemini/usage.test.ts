import { describe, expect, it } from 'vitest';

import { mapGeminiUsageMetadata } from './usage';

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
      cacheReadTokens: 120,
    });
  });

  it('states the wire total untouched when it disagrees with the parts', () => {
    expect(
      mapGeminiUsageMetadata({
        promptTokenCount: 100,
        candidatesTokenCount: 20,
        totalTokenCount: 125,
      }),
    ).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 125 });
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
