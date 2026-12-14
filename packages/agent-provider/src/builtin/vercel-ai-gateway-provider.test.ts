import { createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../openai/index';
import { VercelAIGatewayProvider } from '../vercel-ai-gateway/index';

import type { IExecutor, IProviderCallStatement } from '@robota-sdk/agent-core';

const baseURL = 'https://ai-gateway.vercel.sh/v1';
const model = 'openai/gpt-oss-20b';
const generationId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const usage = {
  prompt_tokens: 2,
  completion_tokens: 3,
  total_tokens: 5,
  cost: 0.5,
  is_byok: false,
};
const messages = [createUserMessage('Hello')];

function wire() {
  const requests: Array<{ method: string | undefined; url: string }> = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push({ method: init?.method, url: String(url) });
    const streaming = String(init?.body).includes('"stream":true');
    const chunk = {
      id: generationId,
      model,
      created: 0,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }],
      usage: null,
    };
    const response = streaming
      ? new Response(
          [chunk, { ...chunk, choices: [], usage }]
            .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
            .join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        )
      : Response.json({
          id: generationId,
          model,
          created: 0,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Hello' },
              finish_reason: 'stop',
            },
          ],
          usage,
        });
    Object.defineProperty(response, 'url', { value: String(url) });
    return response;
  };
  return { requests, client: new OpenAI({ apiKey: 'synthetic', baseURL, fetch, maxRetries: 0 }) };
}

describe('an openai provider pointed at the Vercel AI Gateway URL', () => {
  it('sends exactly one request per call and states an unverified endpoint for each', async () => {
    const { client, requests } = wire();
    const provider = new OpenAIProvider({
      client,
      defaultModel: model,
      apiSurface: 'chat-completions',
    });
    const states: IProviderCallStatement[] = [];
    const options = { onSettlement: (s: IProviderCallStatement) => states.push(s) };
    const reply = await provider.chat(messages, options);
    expect(reply).not.toHaveProperty('usage');
    await provider.chat(messages, { ...options, onTextDelta: () => undefined });
    for await (const part of provider.chatStream(messages, options)) {
      expect(part).not.toHaveProperty('usage');
    }
    expect(states).toHaveLength(3);
    for (const statement of states) {
      expect(statement.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
      expect(statement.usage).toMatchObject({ totalTokens: 5 });
    }
    expect(requests.map((request) => request.method)).toEqual(['POST', 'POST', 'POST']);
  });
});

describe('a Vercel AI Gateway provider', () => {
  it('states the charge the gateway answered with, in the one request it sends', async () => {
    const { client, requests } = wire();
    const provider = new VercelAIGatewayProvider({ client, defaultModel: model });
    const states: IProviderCallStatement[] = [];
    await provider.chat(messages, { onSettlement: (s) => states.push(s) });
    expect(states.map((s) => s.cost)).toEqual([{ status: 'billed', amountMicroUsd: 500_000 }]);
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('states no charge behind an executor', async () => {
    const { requests } = wire();
    const executeChat = vi.fn(async () => ({
      message: {
        id: 'reply',
        role: 'assistant' as const,
        content: 'Hello',
        state: 'complete' as const,
        timestamp: new Date(0),
      },
    }));
    const provider = new VercelAIGatewayProvider({
      executor: { executeChat } as unknown as IExecutor,
      defaultModel: model,
    });
    expect((await provider.chat(messages, { model })).content).toBe('Hello');
    expect(executeChat).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([]);
  });
});
