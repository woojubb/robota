import { describe, expect, it, vi } from 'vitest';

import { GemmaProvider } from '../provider';

import type { IProviderCallStatement, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const MESSAGES: TUniversalMessage[] = [
  { id: 'u1', role: 'user', content: 'hello', state: 'complete', timestamp: new Date(0) },
];

const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'gemma-answered',
  choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
};

function provider(baseURL?: string): GemmaProvider {
  const create = vi.fn().mockResolvedValue(completion);
  const client = {
    ...(baseURL !== undefined && { baseURL }),
    chat: { completions: { create } },
  } as unknown as OpenAI;
  return new GemmaProvider({ client });
}

describe('Gemma on the shared OpenAI-compatible provider', () => {
  it('names the model that answered a completed reply', async () => {
    const reply = await provider().chat(MESSAGES, { model: 'gemma-asked' });
    expect(reply.metadata?.['model']).toBe('gemma-answered');
  });

  it('states an unknown, unpriced cost for a call, even on the default local endpoint', async () => {
    const states: IProviderCallStatement[] = [];
    const reply = await provider('http://localhost:1234/v1').chat(MESSAGES, {
      model: 'gemma',
      onSettlement: (statement) => states.push(statement),
    });
    expect(reply).not.toHaveProperty('usage');
    expect(states).toEqual([
      {
        usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
        cost: { status: 'unknown', reason: 'no-rate' },
      },
    ]);
  });

  it('has no endpoint answer', () => {
    expect(provider().endpointIsVendorDefault).toBeUndefined();
  });
});
