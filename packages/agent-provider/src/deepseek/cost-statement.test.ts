import { createUserMessage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_DEEPSEEK_PROVIDER_BASE_URL, DeepSeekProvider } from './index';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

function providerOn(baseURL: string | undefined): DeepSeekProvider {
  const create = vi.fn().mockResolvedValue({
    id: 'c1',
    object: 'chat.completion',
    created: 0,
    model: 'deepseek-flash',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
  });
  const client = { ...(baseURL !== undefined && { baseURL }), chat: { completions: { create } } };
  return new DeepSeekProvider({
    client: client as unknown as OpenAI,
    defaultModel: 'deepseek-flash',
  });
}

async function statementOf(provider: DeepSeekProvider): Promise<IProviderCallStatement> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat([createUserMessage('hi')], {
    onSettlement: (statement) => states.push(statement),
  });
  expect(reply).not.toHaveProperty('usage');
  expect(states).toHaveLength(1);
  return states[0]!;
}

describe('the cost DeepSeek states', () => {
  it.each([
    ['a custom base URL', 'https://gateway.example/v1'],
    ['a client with no readable base URL', undefined],
    ['its own endpoint', DEFAULT_DEEPSEEK_PROVIDER_BASE_URL],
  ])('is unknown with no rate on %s, beside the raw usage', async (_name, baseURL) => {
    const statement = await statementOf(providerOn(baseURL));
    expect(statement.cost).toEqual({ status: 'unknown', reason: 'no-rate' });
    expect(statement.usage).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 5 });
  });
});
