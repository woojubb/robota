import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../openai/index';
import { VercelAIGatewayProvider } from '../vercel-ai-gateway/index';

import type { IExecutor } from '@robota-sdk/agent-core';

const baseURL = 'https://ai-gateway.vercel.sh/v1';
const model = 'openai/gpt-oss-20b';
const generationId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const usage = { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 };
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
    const response =
      init?.method === 'GET'
        ? Response.json({ data: { id: generationId, model, is_byok: false, total_cost: 0.5 } })
        : streaming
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
  it('sends exactly one request per call and requests no receipt', async () => {
    const { client, requests } = wire();
    const provider = new OpenAIProvider({
      client,
      defaultModel: model,
      apiSurface: 'chat-completions',
    });
    const reply = await provider.chat(messages);
    expect(verifiedProviderCallUsage(reply)).toMatchObject({ totalTokens: 5 });
    expect(verifiedProviderCallUsage(reply)).not.toHaveProperty('billedCostUsd');
    await provider.chat(messages, { onTextDelta: () => undefined });
    const streamed = [];
    for await (const part of provider.chatStream(messages)) streamed.push(part);
    expect(
      streamed
        .map((part) => verifiedProviderCallUsage(part))
        .some((bill) => 'billedCostUsd' in bill),
    ).toBe(false);
    expect(requests.map((request) => request.method)).toEqual(['POST', 'POST', 'POST']);
  });
});

describe('a Vercel AI Gateway provider', () => {
  it('requests a receipt for a call its own endpoint answered', async () => {
    const { client, requests } = wire();
    const provider = new VercelAIGatewayProvider({ client, defaultModel: model });
    expect(verifiedProviderCallUsage(await provider.chat(messages)).billedCostUsd).toBe(0.5);
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET']);
  });

  it('requests no receipt behind an executor', async () => {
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
