import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_DEEPSEEK_PROVIDER_BASE_URL, DeepSeekProvider } from './index';

import type OpenAI from 'openai';

function providerOn(baseURL: string | undefined): DeepSeekProvider {
  const create = vi.fn().mockResolvedValue({
    id: 'c1',
    object: 'chat.completion',
    created: 0,
    model: 'deepseek-v4-flash',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
  });
  const client = { ...(baseURL !== undefined && { baseURL }), chat: { completions: { create } } };
  return new DeepSeekProvider({
    client: client as unknown as OpenAI,
    defaultModel: 'deepseek-v4-flash',
  });
}

describe('the cost DeepSeek states', () => {
  it.each([
    ['a custom base URL', 'https://gateway.example/v1'],
    ['a client with no readable base URL', undefined],
  ])('is unknown on %s', async (_name, baseURL) => {
    const reply = await providerOn(baseURL).chat([createUserMessage('hi')]);
    expect(verifiedProviderCallUsage(reply)).toMatchObject({
      totalTokens: 5,
      estimatedCostUsd: null,
    });
  });

  it('states nothing on its own endpoint, which has no charge reader', async () => {
    const reply = await providerOn(DEFAULT_DEEPSEEK_PROVIDER_BASE_URL).chat([
      createUserMessage('hi'),
    ]);
    expect(verifiedProviderCallUsage(reply)).not.toHaveProperty('estimatedCostUsd');
    expect(verifiedProviderCallUsage(reply)).not.toHaveProperty('billedCostUsd');
  });
});
