import { describe, expect, it } from 'vitest';

import { parseQwenResponsesResponse, readResponsesWireUsage } from '../responses-parser';

describe('Qwen Responses usage', () => {
  it('reads input_tokens_details.cached_tokens as cacheReadTokens', () => {
    expect(
      readResponsesWireUsage({
        input_tokens: 1000,
        output_tokens: 20,
        total_tokens: 1020,
        input_tokens_details: { cached_tokens: 800 },
      }),
    ).toEqual({
      promptTokens: 1000,
      completionTokens: 20,
      totalTokens: 1020,
      cacheReadTokens: 800,
    });
  });

  it('adds no cacheReadTokens when the usage carries no cached-token details', () => {
    const usage = readResponsesWireUsage({
      input_tokens: 1000,
      output_tokens: 20,
      total_tokens: 1020,
    });
    expect(usage).toBeDefined();
    expect(usage).not.toHaveProperty('cacheReadTokens');
  });

  it('leaves a count absent that the wire omitted, as total_tokens here', () => {
    expect(readResponsesWireUsage({ input_tokens: 5000, output_tokens: 100 })).toEqual({
      promptTokens: 5000,
      completionTokens: 100,
    });
  });

  it('puts none of it on the parsed reply', () => {
    const message = parseQwenResponsesResponse(
      {
        id: 'resp-cached',
        model: 'qwen-plus',
        output_text: 'ok',
        output: [],
        status: 'completed',
        usage: { input_tokens: 1000, output_tokens: 20, total_tokens: 1020 },
      },
      { enabledBuiltInTools: [] },
    );
    expect(message).not.toHaveProperty('usage');
    expect(message.metadata).not.toHaveProperty('usageProvenance');
  });
});
