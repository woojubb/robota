import { describe, expect, it, vi, beforeEach } from 'vitest';
import type OpenAI from 'openai';
import type {
  IAssistantMessage,
  IExecutor,
  IProviderCallStatement,
  IProviderNativeRawPayloadEvent,
  IToolSchema,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import {
  DEFAULT_QWEN_PROVIDER_BASE_URL,
  DEFAULT_QWEN_PROVIDER_RESPONSES_BASE_URL,
  QwenProvider,
} from './index';

vi.mock('openai', () => {
  const MockOpenAI = vi.fn().mockImplementation(function () {
    return {
      chat: {
        completions: {
          create: vi.fn(),
        },
      },
      responses: {
        create: vi.fn(),
      },
    };
  });
  return { default: MockOpenAI };
});

/** Qwen registers no prices, so every statement it makes states a cost with no rate. */
const NO_RATE = { status: 'unknown', reason: 'no-rate' } as const;

function statements(): {
  states: IProviderCallStatement[];
  onSettlement: (statement: IProviderCallStatement) => void;
} {
  const states: IProviderCallStatement[] = [];
  return { states, onSettlement: (statement) => states.push(statement) };
}

/** The call's usage and request id are its statement's, not the reply's. */
function expectNoUsage(reply: TUniversalMessage): void {
  for (const key of [
    'usage',
    'usageProvenance',
    'providerRequestId',
    'promptTokens',
    'completionTokens',
    'totalTokens',
  ]) {
    expect(reply).not.toHaveProperty(key);
    expect(reply.metadata ?? {}).not.toHaveProperty(key);
  }
}

const timestamp = new Date('2026-05-01T00:00:00.000Z');

interface IOpenAIClientMock {
  chat: {
    completions: {
      create: ReturnType<typeof vi.fn>;
    };
  };
  responses: {
    create: ReturnType<typeof vi.fn>;
  };
}

function getClient(provider: QwenProvider): IOpenAIClientMock {
  return (provider as unknown as { client: IOpenAIClientMock }).client;
}

function getResponsesClient(provider: QwenProvider): IOpenAIClientMock {
  return (provider as unknown as { responsesClient: IOpenAIClientMock }).responsesClient;
}

function createUserMessage(content: string): TUniversalMessage {
  return {
    id: 'user-1',
    role: 'user',
    content,
    state: 'complete',
    timestamp,
  };
}

function createToolSchema(): IToolSchema {
  return {
    name: 'inspect_file',
    description: 'Inspect a file',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
  };
}

async function* asyncIterableFrom<T>(items: T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

function createChunk(
  content: string,
  finishReason: OpenAI.Chat.ChatCompletionChunk.Choice['finish_reason'] = null,
): OpenAI.Chat.ChatCompletionChunk {
  return {
    id: 'chunk-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'qwen-plus',
    choices: [
      {
        index: 0,
        delta: { content },
        finish_reason: finishReason,
        logprobs: null,
      },
    ],
  };
}

describe('QwenProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates an OpenAI-compatible client with Qwen endpoint options', async () => {
    const OpenAIModule = await import('openai');
    const OpenAIConstructor = vi.mocked(OpenAIModule.default);

    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      timeout: 1000,
    });

    expect(provider.name).toBe('qwen');
    expect(OpenAIConstructor).toHaveBeenCalledWith({
      apiKey: 'dashscope-key',
      baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      timeout: 1000,
    });
  });

  it('uses the documented Qwen OpenAI-compatible base URL by default', async () => {
    const OpenAIModule = await import('openai');
    const OpenAIConstructor = vi.mocked(OpenAIModule.default);

    new QwenProvider({
      apiKey: 'dashscope-key',
    });

    expect(OpenAIConstructor).toHaveBeenCalledWith({
      apiKey: 'dashscope-key',
      baseURL: DEFAULT_QWEN_PROVIDER_BASE_URL,
    });
  });

  it('unwraps executor chat and stream envelopes', async () => {
    const message: IAssistantMessage = {
      ...createUserMessage('from executor'),
      role: 'assistant',
    };
    const executor: IExecutor = {
      executeChat: vi.fn().mockResolvedValue({ message }),
      executeChatStream: vi.fn().mockImplementation(async function* () {
        yield { kind: 'message' as const, message };
        yield { kind: 'terminal' as const };
      }),
      supportsTools: () => true,
      validateConfig: () => true,
      name: 'mock-executor',
      version: '1.0.0',
    };
    const provider = new QwenProvider({ executor });

    await expect(provider.chat([createUserMessage('hello')], { model: 'qwen-plus' })).resolves.toBe(
      message,
    );
    const streamed: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream([createUserMessage('hello')], {
      model: 'qwen-plus',
    })) {
      streamed.push(chunk);
    }
    expect(streamed).toEqual([message]);
  });

  it('creates a Responses API client when provider-side web tools are configured', async () => {
    const OpenAIModule = await import('openai');
    const OpenAIConstructor = vi.mocked(OpenAIModule.default);

    new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true },
    });

    expect(OpenAIConstructor).toHaveBeenCalledWith({
      apiKey: 'dashscope-key',
      baseURL: DEFAULT_QWEN_PROVIDER_RESPONSES_BASE_URL,
    });
  });

  it('reports provider-native web capabilities from built-in web tool options', () => {
    const disabled = new QwenProvider({ apiKey: 'dashscope-key' });
    const enabled = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webFetch: true },
    });

    expect(disabled.getCapabilities().nativeWebTools).toEqual({
      webSearch: {
        supported: true,
        enabled: false,
        source: 'qwen-responses',
        reason: 'Enable builtInWebTools.webSearch or builtInWebTools.webFetch.',
      },
      webFetch: {
        supported: true,
        enabled: false,
        source: 'qwen-responses',
        reason: 'Enable builtInWebTools.webFetch.',
      },
    });
    expect(enabled.getCapabilities().nativeWebTools).toEqual({
      webSearch: { supported: true, enabled: true, source: 'qwen-responses' },
      webFetch: { supported: true, enabled: true, source: 'qwen-responses' },
    });
  });

  it('rejects request-level native web tools when Qwen built-in web tools are disabled', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });

    await expect(
      provider.chat([createUserMessage('Search the web')], {
        model: 'qwen-plus',
        nativeWebTools: { webSearch: true },
      }),
    ).rejects.toThrow(
      'Provider qwen supports native web search but it is not enabled. Enable builtInWebTools.webSearch or builtInWebTools.webFetch.',
    );
  });

  it('sends OpenAI-compatible messages and tools, then parses native tool calls', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 1,
      model: 'qwen-plus',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: '',
            refusal: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'inspect_file',
                  arguments: '{"path":"README.md"}',
                },
              },
            ],
          },
          finish_reason: 'tool_calls',
          logprobs: null,
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 4,
        total_tokens: 14,
      },
    } satisfies OpenAI.Chat.ChatCompletion);

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Inspect README')], {
      model: 'qwen-plus',
      tools: [createToolSchema()],
      onSettlement,
    });

    expect(client.chat.completions.create).toHaveBeenCalledWith({
      model: 'qwen-plus',
      messages: [{ role: 'user', content: 'Inspect README' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'inspect_file',
            description: 'Inspect a file',
            parameters: createToolSchema().parameters,
          },
        },
      ],
      tool_choice: 'auto',
    });
    expect(result.content).toBe('');
    expect(result.metadata?.['finishReason']).toBe('tool_calls');
    if (result.role !== 'assistant') throw new Error('Expected assistant message');
    expectNoUsage(result);
    expect(states).toEqual([
      { usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 }, cost: NO_RATE },
    ]);
    expect(result.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'inspect_file',
          arguments: '{"path":"README.md"}',
        },
      },
    ]);
  });

  it('emits native Chat Completions request and response payloads', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue({
      id: 'qwen-chat-native',
      object: 'chat.completion',
      created: 1,
      model: 'qwen-plus',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'native', refusal: null },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
    } satisfies OpenAI.Chat.ChatCompletion);
    const events: IProviderNativeRawPayloadEvent[] = [];

    await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onProviderNativeRawPayload: (event) => events.push(event),
    });

    expect(events).toEqual([
      expect.objectContaining({
        provider: 'qwen',
        apiSurface: 'chat-completions',
        payloadKind: 'request',
      }),
      expect.objectContaining({
        provider: 'qwen',
        apiSurface: 'chat-completions',
        payloadKind: 'response',
        payload: expect.objectContaining({ id: 'qwen-chat-native' }),
      }),
    ]);
  });

  it('uses streaming assembly when text deltas are requested', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue(
      asyncIterableFrom([createChunk('Hello'), createChunk(' from '), createChunk('Qwen', 'stop')]),
    );
    const onTextDelta = vi.fn();

    const result = await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onTextDelta,
    });

    expect(client.chat.completions.create).toHaveBeenCalledWith({
      model: 'qwen-plus',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
    });
    expect(onTextDelta).toHaveBeenNthCalledWith(1, 'Hello');
    expect(onTextDelta).toHaveBeenNthCalledWith(2, ' from ');
    expect(onTextDelta).toHaveBeenNthCalledWith(3, 'Qwen');
    expect(result.content).toBe('Hello from Qwen');
    expect(result.metadata?.['model']).toBe('qwen-plus');
    expect(result.metadata?.['finishReason']).toBe('stop');
  });

  it('states usage totals from an earlier chunk AND the request ID when a later chunk carries no usage', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    const usageChunk: OpenAI.Chat.ChatCompletionChunk = {
      id: 'chunk-usage',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'qwen-plus',
      choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null, logprobs: null }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    };
    const usageLessChunk = createChunk(' world', 'stop');
    const stream = asyncIterableFrom([usageChunk, usageLessChunk]);
    client.chat.completions.create.mockReturnValue({
      then: (resolve: (value: unknown) => void) => resolve(stream),
      withResponse: async () => ({ data: stream, request_id: 'req_qwen_usage_and_id' }),
    });

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onTextDelta: () => {},
      onSettlement,
    });

    expectNoUsage(result);
    expect(states).toEqual([
      {
        usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
        cost: NO_RATE,
        requestId: 'req_qwen_usage_and_id',
      },
    ]);
  });

  it('emits ordered native Chat Completions stream chunks', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue(
      asyncIterableFrom([createChunk('Hello'), createChunk('Qwen', 'stop')]),
    );
    const events: IProviderNativeRawPayloadEvent[] = [];

    await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onTextDelta: vi.fn(),
      onProviderNativeRawPayload: (event) => events.push(event),
    });

    expect(events.map((event) => event.payloadKind)).toEqual([
      'request',
      'stream_event',
      'stream_event',
    ]);
    expect(
      events.filter((event) => event.payloadKind === 'stream_event').map((event) => event.sequence),
    ).toEqual([0, 1]);
  });

  it('uses Qwen Responses API with web_search when built-in web search is enabled', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true, enableThinking: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue({
      id: 'resp_1',
      model: 'qwen3.6-plus',
      output_text: 'Search-backed answer',
      status: 'completed',
      output: [
        { type: 'web_search_call', id: 'ws_1', status: 'completed' },
        {
          type: 'message',
          content: [{ type: 'output_text', text: 'Search-backed answer' }],
        },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        total_tokens: 14,
        x_tools: { web_search: { count: 1 } },
      },
    });

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Latest Qwen news')], {
      model: 'qwen3.6-plus',
      onSettlement,
    });

    expect(client.responses.create).toHaveBeenCalledWith(
      {
        model: 'qwen3.6-plus',
        input: [{ role: 'user', content: 'Latest Qwen news' }],
        tools: [{ type: 'web_search' }],
        enable_thinking: true,
      },
      undefined,
    );
    expectNoUsage(result);
    expect(states).toEqual([
      { usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 }, cost: NO_RATE },
    ]);
    expect(result.content).toBe('Search-backed answer');
    expect(result.metadata?.['providerToolMode']).toBe('qwen_responses');
    expect(result.metadata?.['providerBuiltInToolsEnabled']).toEqual(['web_search']);
    expect(result.metadata?.['providerBuiltInToolsUsed']).toEqual(['web_search']);
    expect(result.metadata?.['qwenWebSearchCalls']).toBe(1);
  });

  it('omits configured hosted web tools for toolChoice none in direct and streaming requests', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webFetch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create
      .mockResolvedValueOnce({
        id: 'no-tools',
        model: 'qwen3.6-plus',
        output_text: 'ok',
        status: 'completed',
        output: [],
      })
      .mockResolvedValueOnce(
        asyncIterableFrom([
          {
            type: 'response.completed',
            response: {
              id: 'no-tools-stream',
              model: 'qwen3.6-plus',
              output_text: 'ok',
              status: 'completed',
              output: [],
            },
          },
        ]),
      );

    await provider.chat([createUserMessage('hello')], {
      model: 'qwen3.6-plus',
      toolChoice: 'none',
    });
    for await (const _chunk of provider.chatStream([createUserMessage('hello')], {
      model: 'qwen3.6-plus',
      toolChoice: 'none',
    })) {
      /* consume */
    }

    expect(client.responses.create).toHaveBeenCalledTimes(2);
    expect(client.responses.create.mock.calls[0]?.[0]?.tools).toBeUndefined();
    expect(client.responses.create.mock.calls[1]?.[0]?.tools).toBeUndefined();
  });

  it('omits configured hosted web tools when the request withholds them', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true, webFetch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValueOnce({
      id: 'withheld',
      model: 'qwen3.6-plus',
      output_text: 'ok',
      status: 'completed',
      output: [],
    });

    await provider.chat([createUserMessage('hello')], {
      model: 'qwen3.6-plus',
      nativeWebTools: { webSearch: false, webFetch: false },
    });

    expect(client.responses.create.mock.calls[0]?.[0]?.tools).toBeUndefined();
  });

  it('emits native Qwen Responses request and response payloads', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue({
      id: 'qwen-resp-native',
      model: 'qwen3.6-plus',
      output_text: 'Search-backed answer',
      status: 'completed',
      output: [],
    });
    const events: IProviderNativeRawPayloadEvent[] = [];

    await provider.chat([createUserMessage('Latest')], {
      model: 'qwen3.6-plus',
      onProviderNativeRawPayload: (event) => events.push(event),
    });

    expect(events).toEqual([
      expect.objectContaining({
        provider: 'qwen',
        apiSurface: 'responses',
        payloadKind: 'request',
      }),
      expect.objectContaining({
        provider: 'qwen',
        apiSurface: 'responses',
        payloadKind: 'response',
        payload: expect.objectContaining({ id: 'qwen-resp-native' }),
      }),
    ]);
  });

  it('adds web_search and web_extractor when built-in web fetch is enabled', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webFetch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue({
      output_text: 'Fetched answer',
      output: [
        {
          type: 'web_extractor_call',
          id: 'wx_1',
          status: 'completed',
          goal: 'fetch a page',
          output: 'page text',
        },
      ],
      usage: {
        input_tokens: 5,
        output_tokens: 3,
        total_tokens: 8,
        x_tools: { web_search: { count: 1 }, web_extractor: { count: 1 } },
      },
    });

    const result = await provider.chat([createUserMessage('Fetch https://example.com')], {
      model: 'qwen3.6-plus',
    });

    expect(client.responses.create).toHaveBeenCalledWith(
      {
        model: 'qwen3.6-plus',
        input: [{ role: 'user', content: 'Fetch https://example.com' }],
        tools: [{ type: 'web_search' }, { type: 'web_extractor' }],
      },
      undefined,
    );
    expect(result.metadata?.['providerBuiltInToolsEnabled']).toEqual([
      'web_search',
      'web_extractor',
    ]);
    expect(result.metadata?.['qwenWebExtractorCalls']).toBe(1);
  });

  it('streams Qwen Responses API text deltas and records provider-side tool provenance', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webFetch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue(
      asyncIterableFrom([
        { type: 'response.output_text.delta', delta: 'Hello ' },
        {
          type: 'response.output_item.done',
          item: {
            type: 'web_extractor_call',
            id: 'wx_1',
            status: 'completed',
            goal: 'extract page',
            output: 'content',
          },
        },
        { type: 'response.output_text.delta', delta: 'world' },
        {
          type: 'response.completed',
          response: {
            id: 'resp_1',
            model: 'qwen3.6-plus',
            status: 'completed',
            output_text: 'Hello world',
            output: [],
            usage: {
              input_tokens: 12,
              output_tokens: 2,
              total_tokens: 14,
              x_tools: { web_search: { count: 1 }, web_extractor: { count: 1 } },
            },
          },
        },
      ]),
    );
    const onTextDelta = vi.fn();

    const result = await provider.chat([createUserMessage('Fetch example')], {
      model: 'qwen3.6-plus',
      onTextDelta,
    });

    expect(client.responses.create).toHaveBeenCalledWith(
      {
        model: 'qwen3.6-plus',
        input: [{ role: 'user', content: 'Fetch example' }],
        tools: [{ type: 'web_search' }, { type: 'web_extractor' }],
        stream: true,
      },
      undefined,
    );
    expect(onTextDelta).toHaveBeenNthCalledWith(1, 'Hello ');
    expect(onTextDelta).toHaveBeenNthCalledWith(2, 'world');
    expect(result.content).toBe('Hello world');
    expect(result.metadata?.['providerBuiltInToolsUsed']).toEqual(['web_search', 'web_extractor']);
  });

  it('keeps local function tools distinct from provider-side built-in tools', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue({
      output_text: '',
      output: [
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'inspect_file',
          arguments: '{"path":"README.md"}',
        },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        total_tokens: 14,
      },
    });

    const result = await provider.chat([createUserMessage('Inspect README')], {
      model: 'qwen3.6-plus',
      tools: [createToolSchema()],
    });

    expect(client.responses.create).toHaveBeenCalledWith(
      {
        model: 'qwen3.6-plus',
        input: [{ role: 'user', content: 'Inspect README' }],
        tools: [
          { type: 'web_search' },
          {
            type: 'function',
            name: 'inspect_file',
            description: 'Inspect a file',
            parameters: createToolSchema().parameters,
          },
        ],
      },
      undefined,
    );
    if (result.role !== 'assistant') throw new Error('Expected assistant message');
    expect(result.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'inspect_file',
          arguments: '{"path":"README.md"}',
        },
      },
    ]);
    expect(result.metadata?.['providerBuiltInToolsUsed']).toBeUndefined();
  });

  it('yields universal assistant messages from direct chatStream chunks', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue(
      asyncIterableFrom([createChunk('Part one'), createChunk(' done', 'stop')]),
    );

    const chunks: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream?.([createUserMessage('Stream')], {
      model: 'qwen-plus',
    }) ?? []) {
      chunks.push(chunk);
    }

    expect(client.chat.completions.create).toHaveBeenCalledWith({
      model: 'qwen-plus',
      messages: [{ role: 'user', content: 'Stream' }],
      stream: true,
    });
    expect(chunks.map((chunk) => chunk.content)).toEqual(['Part one', ' done']);
    expect(chunks[1]?.metadata?.['isComplete']).toBe(true);
  });

  it('carries the server-returned request ID (response._request_id) onto metadata for chat-completions', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue({
      id: 'qwen-req-id',
      _request_id: 'req_qwen_123',
      object: 'chat.completion',
      created: 1,
      model: 'qwen-plus',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'hi', refusal: null },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
    } satisfies OpenAI.Chat.ChatCompletion & { _request_id: string });

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onSettlement,
    });

    expectNoUsage(result);
    expect(states).toHaveLength(1);
    expect(states[0]?.requestId).toBe('req_qwen_123');
  });

  it('never fabricates a request ID when the chat-completions response has no _request_id', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue({
      id: 'qwen-no-req-id',
      object: 'chat.completion',
      created: 1,
      model: 'qwen-plus',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'hi', refusal: null },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
    } satisfies OpenAI.Chat.ChatCompletion);

    const { states, onSettlement } = statements();
    await provider.chat([createUserMessage('Hello')], { model: 'qwen-plus', onSettlement });

    expect(states).toHaveLength(1);
    expect(states[0]).not.toHaveProperty('requestId');
  });

  it('carries the server-returned request ID onto every yielded chat-completions chunk when withResponse is available', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    const stream = asyncIterableFrom([createChunk('Part one'), createChunk(' done', 'stop')]);
    client.chat.completions.create.mockReturnValue({
      then: (resolve: (value: unknown) => void) => resolve(stream),
      withResponse: async () => ({ data: stream, request_id: 'req_qwen_stream' }),
    });

    const { states, onSettlement } = statements();
    const chunks: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream?.([createUserMessage('Stream')], {
      model: 'qwen-plus',
      onSettlement,
    }) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks.length).toBeGreaterThan(0);
    chunks.forEach(expectNoUsage);
    expect(states).toHaveLength(1);
    expect(states[0]?.requestId).toBe('req_qwen_stream');
  });

  it('carries the server-returned request ID onto the assembled chat-completions streaming message when withResponse is available', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    const stream = asyncIterableFrom([createChunk('Hello'), createChunk(' from Qwen', 'stop')]);
    client.chat.completions.create.mockReturnValue({
      then: (resolve: (value: unknown) => void) => resolve(stream),
      withResponse: async () => ({ data: stream, request_id: 'req_qwen_assembly' }),
    });

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onTextDelta: () => {},
      onSettlement,
    });

    expectNoUsage(result);
    expect(states).toHaveLength(1);
    expect(states[0]?.requestId).toBe('req_qwen_assembly');
  });

  it('states no request id for an assembled chat-completions stream when withResponse is unavailable', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockResolvedValue(
      asyncIterableFrom([createChunk('Hello'), createChunk(' there', 'stop')]),
    );

    const { states, onSettlement } = statements();
    await provider.chat([createUserMessage('Hello')], {
      model: 'qwen-plus',
      onTextDelta: () => {},
      onSettlement,
    });

    expect(states).toHaveLength(1);
    expect(states[0]).not.toHaveProperty('requestId');
  });

  it('carries the server-returned request ID (response._request_id) onto metadata for the Responses API', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue({
      id: 'resp_req_id',
      _request_id: 'req_qwen_responses_123',
      model: 'qwen3.6-plus',
      output_text: 'Search-backed answer',
      status: 'completed',
      output: [],
    });

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Latest Qwen news')], {
      model: 'qwen3.6-plus',
      onSettlement,
    });

    expectNoUsage(result);
    expect(states).toEqual([{ cost: NO_RATE, requestId: 'req_qwen_responses_123' }]);
  });

  it('never fabricates a request ID when the Responses API payload has no _request_id', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webSearch: true },
    });
    const client = getResponsesClient(provider);
    client.responses.create.mockResolvedValue({
      id: 'resp_no_req_id',
      model: 'qwen3.6-plus',
      output_text: 'Search-backed answer',
      status: 'completed',
      output: [],
    });

    const { states, onSettlement } = statements();
    await provider.chat([createUserMessage('Latest Qwen news')], {
      model: 'qwen3.6-plus',
      onSettlement,
    });

    expect(states).toEqual([{ cost: NO_RATE }]);
  });

  it('carries the server-returned request ID onto the assembled Responses API streaming message when withResponse is available', async () => {
    const provider = new QwenProvider({
      apiKey: 'dashscope-key',
      builtInWebTools: { webFetch: true },
    });
    const client = getResponsesClient(provider);
    const stream = asyncIterableFrom([
      { type: 'response.output_text.delta', delta: 'Hello ' },
      {
        type: 'response.completed',
        response: {
          id: 'resp_1',
          model: 'qwen3.6-plus',
          status: 'completed',
          output_text: 'Hello world',
          output: [],
        },
      },
    ]);
    client.responses.create.mockReturnValue({
      then: (resolve: (value: unknown) => void) => resolve(stream),
      withResponse: async () => ({ data: stream, request_id: 'req_qwen_responses_stream' }),
    });

    const { states, onSettlement } = statements();
    const result = await provider.chat([createUserMessage('Fetch example')], {
      model: 'qwen3.6-plus',
      onTextDelta: () => {},
      onSettlement,
    });

    expectNoUsage(result);
    expect(states).toEqual([{ cost: NO_RATE, requestId: 'req_qwen_responses_stream' }]);
  });

  it('wraps upstream chat failures with Qwen context', async () => {
    const provider = new QwenProvider({ apiKey: 'dashscope-key' });
    const client = getClient(provider);
    client.chat.completions.create.mockRejectedValue(new Error('Invalid API key'));

    await expect(
      provider.chat([createUserMessage('Hello')], { model: 'qwen-plus' }),
    ).rejects.toThrow('Qwen chat failed: Invalid API key');
  });
});
