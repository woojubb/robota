import { describe, expect, it, vi } from 'vitest';

import { OpenAICompatibleProvider } from './provider';

import type { TSharedOpenAICompatibleRequestParams } from './request-builder';
import type { IChatOptions, IExecutor, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const SPEC = {
  name: 'example',
  label: 'Example',
  capabilities: { supportsTools: true, supportsStreaming: true },
} as never;

const MESSAGES: TUniversalMessage[] = [
  { id: 'm1', state: 'complete', role: 'user', content: 'hello', timestamp: new Date(0) },
] as unknown as TUniversalMessage[];

const TOOL = {
  name: 'read_file',
  description: 'Read a file',
  parameters: { type: 'object', properties: {}, required: [] },
};

function fakeClient(): { client: OpenAI; create: ReturnType<typeof vi.fn> } {
  const create = vi.fn().mockResolvedValue({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  });
  return { client: { chat: { completions: { create } } } as unknown as OpenAI, create };
}

async function sentBody(
  provider: OpenAICompatibleProvider,
  create: ReturnType<typeof vi.fn>,
  options: IChatOptions,
): Promise<Record<string, unknown>> {
  await provider.chat(MESSAGES, options);
  return create.mock.calls[0]![0] as Record<string, unknown>;
}

describe('OpenAICompatibleProvider request options', () => {
  it('refuses extraBody and parallelToolCalls with an executor, naming the provider', () => {
    const executor = {} as IExecutor;
    expect(
      () => new OpenAICompatibleProvider(SPEC, { executor, extraBody: { seed: 1 } }, vi.fn()),
    ).toThrow(/Example extraBody and parallelToolCalls cannot be used with an executor/);
    expect(
      () => new OpenAICompatibleProvider(SPEC, { executor, parallelToolCalls: false }, vi.fn()),
    ).toThrow(/Example extraBody and parallelToolCalls cannot be used with an executor/);
  });

  it('accepts an executor when neither option is set', () => {
    const executor = {} as IExecutor;
    expect(() => new OpenAICompatibleProvider(SPEC, { executor }, vi.fn())).not.toThrow();
  });

  it('rejects a provider-managed extraBody field and a non-boolean policy at construction', () => {
    const { client } = fakeClient();
    expect(
      () => new OpenAICompatibleProvider(SPEC, { client, extraBody: { model: 'x' } }, vi.fn()),
    ).toThrow(/provider-managed field model/);
    expect(
      () =>
        new OpenAICompatibleProvider(SPEC, { client, parallelToolCalls: 'no' as never }, vi.fn()),
    ).toThrow(/parallelToolCalls must be a boolean/);
  });

  it('sends extraBody and the parallel policy with the request', async () => {
    const { client, create } = fakeClient();
    const provider = new OpenAICompatibleProvider(
      SPEC,
      { client, defaultModel: 'm', extraBody: { seed: 7 }, parallelToolCalls: false },
      vi.fn(),
    );
    const body = await sentBody(provider, create, { tools: [TOOL] } as IChatOptions);
    expect(body.seed).toBe(7);
    expect(body.parallel_tool_calls).toBe(false);
  });

  it('puts extraBody fields below the fields a subclass adds', async () => {
    class Subclass extends OpenAICompatibleProvider {
      protected override extendRequest(
        request: TSharedOpenAICompatibleRequestParams & Record<string, unknown>,
      ): TSharedOpenAICompatibleRequestParams & Record<string, unknown> {
        return { ...request, thinking: { type: 'enabled' } };
      }
    }
    const { client, create } = fakeClient();
    const provider = new Subclass(
      SPEC,
      { client, defaultModel: 'm', extraBody: { thinking: { type: 'disabled' }, seed: 3 } },
      vi.fn(),
    );
    const body = await sentBody(provider, create, {} as IChatOptions);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.seed).toBe(3);
  });
});
