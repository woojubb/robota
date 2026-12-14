import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OpenAIProvider } from './provider';
import type {
  IProviderCallStatement,
  IProviderNativeRawPayloadEvent,
  TUniversalMessage,
  ILogger,
} from '@robota-sdk/agent-core';
import type { IPayloadLogger } from './interfaces/payload-logger';

// Mock OpenAI SDK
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

function createMockLogger(): ILogger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    log: vi.fn(),
  };
}

function createMockPayloadLogger(enabled = true): IPayloadLogger {
  return {
    isEnabled: vi.fn().mockReturnValue(enabled),
    logPayload: vi.fn().mockResolvedValue(undefined),
  };
}

/** What a reply may not carry: the call's usage and request id belong to its statement. */
const REPLY_USAGE_KEYS = [
  'inputTokens',
  'outputTokens',
  'promptTokens',
  'completionTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'usageProvenance',
  'usage',
  'providerRequestId',
] as const;

function expectNoUsage(reply: TUniversalMessage): void {
  for (const key of REPLY_USAGE_KEYS) {
    expect(reply).not.toHaveProperty(key);
    expect(reply.metadata ?? {}).not.toHaveProperty(key);
  }
}

function statements(): {
  states: IProviderCallStatement[];
  onSettlement: (statement: IProviderCallStatement) => void;
} {
  const states: IProviderCallStatement[] = [];
  return { states, onSettlement: (statement) => states.push(statement) };
}

function createUserMessage(content: string): TUniversalMessage {
  return { id: 'msg-1', state: 'complete' as const, role: 'user', content, timestamp: new Date() };
}

function createSystemMessage(content: string): TUniversalMessage {
  return {
    id: 'msg-1',
    state: 'complete' as const,
    role: 'system',
    content,
    timestamp: new Date(),
  };
}

describe('OpenAIProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('constructor', () => {
    it('should throw when no client, apiKey, or executor is provided', () => {
      expect(() => new OpenAIProvider({})).toThrow(
        'Either OpenAI client, apiKey, or executor is required',
      );
    });

    it('should create provider with apiKey', () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      expect(provider.name).toBe('openai');
      expect(provider.version).toBe('1.0.0');
    });

    it('exposes onTextDelta so Session can wire streaming callbacks', () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      expect('onTextDelta' in provider).toBe(true);
    });

    it('should create provider with client', () => {
      const mockClient = { chat: { completions: { create: vi.fn() } } };
      const provider = new OpenAIProvider({ client: mockClient as never });
      expect(provider.name).toBe('openai');
    });

    it('should create provider with executor (no apiKey needed)', () => {
      const mockExecutor = {
        chat: vi.fn(),
        chatStream: vi.fn(),
      };
      const provider = new OpenAIProvider({ executor: mockExecutor as never });
      expect(provider.name).toBe('openai');
    });

    it('should accept custom logger', () => {
      const logger = createMockLogger();
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        apiSurface: 'chat-completions',
        logger,
      });
      expect(provider.name).toBe('openai');
    });

    it('should accept payload logger', () => {
      const payloadLogger = createMockPayloadLogger();
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        apiSurface: 'chat-completions',
        payloadLogger,
      });
      expect(provider.name).toBe('openai');
    });
  });

  describe('supportsTools', () => {
    it('should return true', () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      expect(provider.supportsTools()).toBe(true);
    });
  });

  describe('capabilities', () => {
    it('reports OpenAI-compatible Chat Completions native web tools as unsupported', () => {
      const provider = new OpenAIProvider({
        apiKey: 'local-key',
        baseURL: 'http://localhost:1234/v1',
      });

      expect(provider.getCapabilities().nativeWebTools).toEqual({
        webSearch: {
          supported: false,
          enabled: false,
          source: 'openai-compatible-chat-completions',
          reason:
            'OpenAI-compatible Chat Completions endpoints support declared function tools, not provider-native web search.',
        },
        webFetch: {
          supported: false,
          enabled: false,
          source: 'openai-compatible-chat-completions',
          reason:
            'OpenAI-compatible Chat Completions endpoints support declared function tools, not provider-native web fetch.',
        },
      });
    });

    it('rejects per-request native web tools before transport execution', async () => {
      const provider = new OpenAIProvider({
        apiKey: 'local-key',
        baseURL: 'http://localhost:1234/v1',
      });

      await expect(
        provider.chat([createUserMessage('Search the web')], {
          model: 'local-model',
          nativeWebTools: { webSearch: true },
        }),
      ).rejects.toThrow(
        'Provider openai does not support native web search. OpenAI-compatible Chat Completions endpoints support declared function tools, not provider-native web search.',
      );
    });
  });

  describe('validateConfig', () => {
    it('should return true when client is available', () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      expect(provider.validateConfig()).toBe(true);
    });

    it('should return false when using executor (no client)', () => {
      const mockExecutor = { chat: vi.fn(), chatStream: vi.fn() };
      const provider = new OpenAIProvider({ executor: mockExecutor as never });
      // No client when using executor
      expect(provider.validateConfig()).toBe(false);
    });
  });

  describe('dispose', () => {
    it('should complete without error', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      await expect(provider.dispose()).resolves.toBeUndefined();
    });
  });

  describe('Responses API path', () => {
    it('uses Responses API by default for official OpenAI profiles', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      client.responses.create.mockResolvedValue({
        id: 'resp-test',
        model: 'gpt-4o',
        output_text: 'Hi there!',
        output: [],
        usage: { input_tokens: 4, output_tokens: 3, total_tokens: 7 },
        status: 'completed',
      });

      const { states, onSettlement } = statements();
      const result = await provider.chat(messages, { model: 'gpt-4o', onSettlement });

      expect(result.role).toBe('assistant');
      expect(result.content).toBe('Hi there!');
      expectNoUsage(result);
      expect(states).toEqual([
        {
          usage: { promptTokens: 4, completionTokens: 3, totalTokens: 7 },
          cost: { status: 'unknown', reason: 'unverified-endpoint' },
        },
      ]);
      expect(client.responses.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-4o',
          input: [expect.objectContaining({ role: 'user', content: 'Hello' })],
        }),
        undefined,
      );
    });

    it('carries the server-returned request ID (response._request_id) onto metadata', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      client.responses.create.mockResolvedValue({
        id: 'resp-test',
        model: 'gpt-4o',
        output_text: 'Hi there!',
        output: [],
        status: 'completed',
        _request_id: 'req_responses_1',
      });

      const { states, onSettlement } = statements();
      const result = await provider.chat(messages, { model: 'gpt-4o', onSettlement });

      expectNoUsage(result);
      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_responses_1');
      expect(states[0]).not.toHaveProperty('usage');
    });

    it('never fabricates a request ID when the Responses payload has no _request_id', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      client.responses.create.mockResolvedValue({
        id: 'resp-test',
        model: 'gpt-4o',
        output_text: 'Hi there!',
        output: [],
        status: 'completed',
      });

      const { states, onSettlement } = statements();
      await provider.chat(messages, { model: 'gpt-4o', onSettlement });

      expect(states).toHaveLength(1);
      expect(states[0]).not.toHaveProperty('requestId');
    });

    it('emits native Responses request and response payloads before normalization', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      client.responses.create.mockResolvedValue({
        id: 'resp-native',
        model: 'gpt-4o',
        output_text: 'Native payload',
        output: [],
        status: 'completed',
      });
      const events: IProviderNativeRawPayloadEvent[] = [];

      await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4o',
        onProviderNativeRawPayload: (event) => events.push(event),
      });

      expect(events).toEqual([
        expect.objectContaining({
          provider: 'openai',
          apiSurface: 'responses',
          payloadKind: 'request',
          payload: expect.objectContaining({ model: 'gpt-4o' }),
        }),
        expect.objectContaining({
          provider: 'openai',
          apiSurface: 'responses',
          payloadKind: 'response',
          payload: expect.objectContaining({ id: 'resp-native' }),
        }),
      ]);
    });

    it('maps function tools and function_call output items through Responses', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const messages: TUniversalMessage[] = [createUserMessage('Weather in Seoul')];
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      client.responses.create.mockResolvedValue({
        id: 'resp-tools',
        output_text: '',
        output: [
          {
            type: 'function_call',
            call_id: 'call_weather',
            name: 'get_weather',
            arguments: '{"city":"Seoul"}',
          },
        ],
        status: 'completed',
      });

      const result = await provider.chat(messages, {
        model: 'gpt-4o',
        tools: [
          {
            name: 'get_weather',
            description: 'Get weather',
            parameters: { type: 'object' as const, properties: { city: { type: 'string' } } },
          },
        ],
      });

      expect(client.responses.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: [
            expect.objectContaining({
              type: 'function',
              name: 'get_weather',
              strict: false,
            }),
          ],
          tool_choice: 'auto',
        }),
        undefined,
      );
      expect((result as { toolCalls?: unknown[] }).toolCalls).toEqual([
        {
          id: 'call_weather',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"Seoul"}' },
        },
      ]);
    });

    it('maps structured outputs to Responses text.format', async () => {
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        responseFormat: 'json_schema',
        jsonSchema: {
          name: 'person',
          schema: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
            additionalProperties: false,
          },
          strict: true,
        },
      });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      client.responses.create.mockResolvedValue({
        output_text: '{"name":"Jane"}',
        output: [],
        status: 'completed',
      });

      await provider.chat([createUserMessage('Jane, 54')], { model: 'gpt-4o' });

      expect(client.responses.create).toHaveBeenCalledWith(
        expect.objectContaining({
          text: {
            format: expect.objectContaining({
              type: 'json_schema',
              name: 'person',
              strict: true,
            }),
          },
        }),
        undefined,
      );
    });

    it('streams Responses text deltas and returns an assembled message', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      async function* streamResponses() {
        yield { type: 'response.output_text.delta', delta: 'Hello' };
        yield { type: 'response.output_text.delta', delta: ' world' };
        yield {
          type: 'response.completed',
          response: {
            id: 'resp-stream',
            output_text: 'Hello world',
            output: [],
            status: 'completed',
          },
        };
      }
      client.responses.create.mockResolvedValue(streamResponses());
      const deltas: string[] = [];

      const result = await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4o',
        onTextDelta: (delta) => deltas.push(delta),
      });

      expect(deltas).toEqual(['Hello', ' world']);
      expect(result.content).toBe('Hello world');
      expect(client.responses.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4o', stream: true }),
        undefined,
      );
    });

    it('streams Responses reasoning summary deltas to onThinkingDelta apart from the reply', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      async function* streamResponses() {
        yield { type: 'response.reasoning_summary_text.delta', delta: 'Considering' };
        yield { type: 'response.reasoning_summary_text.delta', delta: ' it.' };
        yield { type: 'response.output_text.delta', delta: 'Done' };
        yield {
          type: 'response.completed',
          response: { id: 'resp-think', output_text: 'Done', output: [], status: 'completed' },
        };
      }
      client.responses.create.mockResolvedValue(streamResponses());
      const thoughts: string[] = [];
      const deltas: string[] = [];

      const result = await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4o',
        onTextDelta: (delta) => deltas.push(delta),
        onThinkingDelta: (delta) => thoughts.push(delta),
      });

      expect(thoughts).toEqual(['Considering', ' it.']);
      expect(deltas).toEqual(['Done']);
      expect(result.content).toBe('Done');
    });

    it('carries the server-returned request ID onto the assembled streaming Responses message when withResponse is available', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      async function* streamResponses() {
        yield { type: 'response.output_text.delta', delta: 'Hello' };
        yield {
          type: 'response.completed',
          response: { id: 'resp-stream', output_text: 'Hello', output: [], status: 'completed' },
        };
      }
      const stream = streamResponses();
      client.responses.create.mockReturnValue({
        then: (resolve: (value: unknown) => void) => resolve(stream),
        withResponse: async () => ({ data: stream, request_id: 'req_responses_stream_1' }),
      });

      const { states, onSettlement } = statements();
      const result = await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4o',
        onTextDelta: () => {},
        onSettlement,
      });

      expectNoUsage(result);
      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_responses_stream_1');
      // The terminal event carried no usage object, so none is stated.
      expect(states[0]?.usage).toBeUndefined();
    });

    it('emits ordered native Responses stream events', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      async function* streamResponses() {
        yield { type: 'response.output_text.delta', delta: 'Hello' };
        yield {
          type: 'response.completed',
          response: {
            id: 'resp-stream-native',
            output_text: 'Hello',
            output: [],
            status: 'completed',
          },
        };
      }
      client.responses.create.mockResolvedValue(streamResponses());
      const events: IProviderNativeRawPayloadEvent[] = [];

      await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4o',
        onTextDelta: vi.fn(),
        onProviderNativeRawPayload: (event) => events.push(event),
      });

      expect(events.map((event) => event.payloadKind)).toEqual([
        'request',
        'stream_event',
        'stream_event',
      ]);
      expect(events.filter((event) => event.payloadKind === 'stream_event')).toEqual([
        expect.objectContaining({
          sequence: 0,
          payload: expect.objectContaining({ delta: 'Hello' }),
        }),
        expect.objectContaining({
          sequence: 1,
          payload: expect.objectContaining({ type: 'response.completed' }),
        }),
      ]);
    });

    it('yields Responses chatStream deltas before the stream completes', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test' });
      const client = (
        provider as unknown as {
          client: { responses: { create: ReturnType<typeof vi.fn> } };
        }
      ).client;
      let releaseSecondDelta: (() => void) | undefined;
      let streamCompleted = false;
      const secondDeltaGate = new Promise<void>((resolve) => {
        releaseSecondDelta = resolve;
      });
      async function* streamResponses() {
        yield { type: 'response.output_text.delta', delta: 'Hello' };
        await secondDeltaGate;
        yield { type: 'response.output_text.delta', delta: ' world' };
        yield {
          type: 'response.completed',
          response: {
            id: 'resp-stream-live',
            output_text: 'Hello world',
            output: [],
            status: 'completed',
          },
        };
        streamCompleted = true;
      }
      client.responses.create.mockResolvedValue(streamResponses());

      const stream = provider.chatStream([createUserMessage('Hello')], { model: 'gpt-4o' });
      const iterator = stream[Symbol.asyncIterator]();

      const first = await iterator.next();
      expect(first.done).toBe(false);
      expect(first.value.content).toBe('Hello');
      expect(streamCompleted).toBe(false);

      releaseSecondDelta?.();
      const second = await iterator.next();
      const final = await iterator.next();

      expect(second.value.content).toBe(' world');
      expect(final.value.content).toBe('');
      expect(final.value.metadata?.isComplete).toBe(true);
      expect(streamCompleted).toBe(true);
    });

    it('keeps baseURL profiles on Chat Completions by default', async () => {
      const provider = new OpenAIProvider({
        apiKey: 'local-key',
        baseURL: 'http://localhost:1234/v1',
        defaultModel: 'local-model',
      });
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        choices: [
          {
            message: { role: 'assistant', content: 'local result' },
            finish_reason: 'stop',
          },
        ],
      });

      await provider.chat([createUserMessage('Hello')]);

      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'local-model' }),
      );
    });
  });

  describe('chat (direct API path)', () => {
    it('should throw when model is not specified', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      await expect(provider.chat(messages, {})).rejects.toThrow(
        'OpenAI chat failed: Model is required in chat options',
      );
    });

    it('should throw when client is not available', async () => {
      const mockExecutor = {
        chat: vi.fn().mockRejectedValue(new Error('Executor error')),
        chatStream: vi.fn(),
      };
      const provider = new OpenAIProvider({ executor: mockExecutor as never });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      await expect(provider.chat(messages, { model: 'gpt-4' })).rejects.toThrow();
    });

    it('should call OpenAI API with correct parameters', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [
        createSystemMessage('You are helpful'),
        createUserMessage('Hello'),
      ];

      // Access the mocked client
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi there!', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      const result = await provider.chat(messages, {
        model: 'gpt-4',
        temperature: 0.5,
        maxTokens: 100,
      });

      expect(result.role).toBe('assistant');
      expect(result.content).toBe('Hi there!');
      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-4',
          temperature: 0.5,
          max_tokens: 100,
        }),
      );
    });

    it('carries the server-returned request ID (response._request_id) onto metadata', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        _request_id: 'req_openai_123',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi there!', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      const { states, onSettlement } = statements();
      const result = await provider.chat(messages, { model: 'gpt-4', onSettlement });

      expectNoUsage(result);
      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_openai_123');
    });

    it('never fabricates a request ID when the response has no _request_id', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi there!', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      const { states, onSettlement } = statements();
      await provider.chat(messages, { model: 'gpt-4', onSettlement });

      expect(states).toHaveLength(1);
      expect(states[0]).not.toHaveProperty('requestId');
    });

    it('emits native Chat Completions request and response payloads before normalization', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-native',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });
      const events: IProviderNativeRawPayloadEvent[] = [];

      await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4',
        onProviderNativeRawPayload: (event) => events.push(event),
      });

      expect(events).toEqual([
        expect.objectContaining({
          provider: 'openai',
          apiSurface: 'chat-completions',
          payloadKind: 'request',
          payload: expect.objectContaining({ model: 'gpt-4' }),
        }),
        expect.objectContaining({
          provider: 'openai',
          apiSurface: 'chat-completions',
          payloadKind: 'response',
          payload: expect.objectContaining({ id: 'chatcmpl-native' }),
        }),
      ]);
    });

    it('should include tools in request when provided', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Search')];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Result', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      const tools = [
        {
          name: 'search',
          description: 'Search web',
          parameters: { type: 'object' as const, properties: {} },
        },
      ];

      await provider.chat(messages, { model: 'gpt-4', tools });

      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: expect.arrayContaining([
            expect.objectContaining({
              type: 'function',
              function: expect.objectContaining({ name: 'search' }),
            }),
          ]),
          tool_choice: 'auto',
        }),
      );
    });

    it('should wrap API errors with descriptive message', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockRejectedValue(new Error('Insufficient quota'));

      await expect(provider.chat(messages, { model: 'gpt-4' })).rejects.toThrow(
        'OpenAI chat failed: Insufficient quota',
      );
    });

    it('should call payload logger when enabled', async () => {
      const payloadLogger = createMockPayloadLogger(true);
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        apiSurface: 'chat-completions',
        payloadLogger,
      });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      await provider.chat(messages, { model: 'gpt-4' });

      expect(payloadLogger.logPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-4',
          messagesCount: 1,
        }),
        'chat',
      );
    });

    it('should not call payload logger when disabled', async () => {
      const payloadLogger = createMockPayloadLogger(false);
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        apiSurface: 'chat-completions',
        payloadLogger,
      });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      await provider.chat(messages, { model: 'gpt-4' });

      expect(payloadLogger.logPayload).not.toHaveBeenCalled();
    });

    it('should convert all message types correctly', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [
        createSystemMessage('System prompt'),
        createUserMessage('User question'),
        {
          id: 'msg-3',
          state: 'complete' as const,
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'calc', arguments: '{"a":1}' },
            },
          ],
          timestamp: new Date(),
        },
        {
          id: 'msg-4',
          state: 'complete' as const,
          role: 'tool',
          content: '{"result":42}',
          toolCallId: 'call_1',
          name: 'calc',
          timestamp: new Date(),
        },
      ];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Done', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      await provider.chat(messages, { model: 'gpt-4' });

      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({ role: 'system', content: 'System prompt' }),
            expect.objectContaining({ role: 'user', content: 'User question' }),
            expect.objectContaining({
              role: 'assistant',
              content: null,
              tool_calls: expect.arrayContaining([expect.objectContaining({ id: 'call_1' })]),
            }),
            expect.objectContaining({
              role: 'tool',
              tool_call_id: 'call_1',
            }),
          ]),
        }),
      );
    });
  });

  describe('chatStream (direct API path)', () => {
    it('should throw when model is not specified', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      await expect(async () => {
        for await (const _chunk of provider.chatStream(messages, {})) {
          // consume
        }
      }).rejects.toThrow('OpenAI stream failed: Model is required in chat options');
    });

    it('should throw when client is not available (executor mode)', async () => {
      const mockExecutor = {
        chat: vi.fn(),
        chatStream: vi.fn().mockImplementation(function () {
          throw new Error('Executor stream error');
        }),
      };
      const provider = new OpenAIProvider({ executor: mockExecutor as never });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      await expect(async () => {
        for await (const _chunk of provider.chatStream(messages, { model: 'gpt-4' })) {
          // consume
        }
      }).rejects.toThrow();
    });

    it('should yield streaming chunks from OpenAI API', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      // Create async iterable mock stream
      async function* mockStream() {
        yield {
          id: 'chunk-1',
          object: 'chat.completion.chunk',
          created: Date.now(),
          model: 'gpt-4',
          choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null, logprobs: null }],
        };
        yield {
          id: 'chunk-2',
          object: 'chat.completion.chunk',
          created: Date.now(),
          model: 'gpt-4',
          choices: [
            { index: 0, delta: { content: ' world' }, finish_reason: null, logprobs: null },
          ],
        };
        yield {
          id: 'chunk-3',
          object: 'chat.completion.chunk',
          created: Date.now(),
          model: 'gpt-4',
          choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop', logprobs: null }],
        };
      }

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(mockStream());

      const results: TUniversalMessage[] = [];
      for await (const chunk of provider.chatStream(messages, { model: 'gpt-4' })) {
        results.push(chunk);
      }

      expect(results).toHaveLength(3);
      expect(results[0].content).toBe('Hello');
      expect(results[1].content).toBe(' world');
    });

    it('carries the server-returned request ID onto every yielded chunk when withResponse is available', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      async function* mockStream() {
        yield {
          id: 'chunk-1',
          object: 'chat.completion.chunk',
          created: Date.now(),
          model: 'gpt-4',
          choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop', logprobs: null }],
        };
      }
      const stream = mockStream();

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockReturnValue({
        then: (resolve: (value: unknown) => void) => resolve(stream),
        withResponse: async () => ({ data: stream, request_id: 'req_stream_openai' }),
      });

      const { states, onSettlement } = statements();
      const results: TUniversalMessage[] = [];
      for await (const chunk of provider.chatStream(messages, { model: 'gpt-4', onSettlement })) {
        results.push(chunk);
      }

      expect(results.length).toBeGreaterThan(0);
      results.forEach(expectNoUsage);
      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_stream_openai');
    });

    it('should wrap API errors with descriptive message for streaming', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockRejectedValue(new Error('Rate limit exceeded'));

      await expect(async () => {
        for await (const _chunk of provider.chatStream(messages, { model: 'gpt-4' })) {
          // consume
        }
      }).rejects.toThrow('OpenAI stream failed: Rate limit exceeded');
    });

    it('should call payload logger for stream when enabled', async () => {
      const payloadLogger = createMockPayloadLogger(true);
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        apiSurface: 'chat-completions',
        payloadLogger,
      });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];

      async function* mockStream() {
        yield {
          id: 'chunk-1',
          object: 'chat.completion.chunk',
          created: Date.now(),
          model: 'gpt-4',
          choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop', logprobs: null }],
        };
      }

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(mockStream());

      for await (const _chunk of provider.chatStream(messages, { model: 'gpt-4' })) {
        // consume
      }

      expect(payloadLogger.logPayload).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4' }),
        'stream',
      );
    });

    it('should include tools in streaming request when provided', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Search')];

      async function* mockStream() {
        yield {
          id: 'chunk-1',
          object: 'chat.completion.chunk',
          created: Date.now(),
          model: 'gpt-4',
          choices: [
            { index: 0, delta: { content: 'Result' }, finish_reason: 'stop', logprobs: null },
          ],
        };
      }

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(mockStream());

      const tools = [
        {
          name: 'search',
          description: 'Search web',
          parameters: { type: 'object' as const, properties: {} },
        },
      ];

      for await (const _chunk of provider.chatStream(messages, { model: 'gpt-4', tools })) {
        // consume
      }

      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          stream: true,
          tools: expect.arrayContaining([
            expect.objectContaining({
              type: 'function',
              function: expect.objectContaining({ name: 'search' }),
            }),
          ]),
          tool_choice: 'auto',
        }),
      );
    });
  });

  describe('chat streaming assembly', () => {
    async function* createTextStream() {
      yield {
        id: 'chunk-1',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null, logprobs: null }],
      };
      yield {
        id: 'chunk-2',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [{ index: 0, delta: { content: ' world' }, finish_reason: null, logprobs: null }],
      };
      yield {
        id: 'chunk-3',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop', logprobs: null }],
      };
    }

    async function* createToolCallStream() {
      yield {
        id: 'chunk-1',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_weather',
                  type: 'function',
                  function: { name: 'get_weather', arguments: '{"city"' },
                },
              ],
            },
            finish_reason: null,
            logprobs: null,
          },
        ],
      };
      yield {
        id: 'chunk-2',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: ':"Seoul"}' },
                },
              ],
            },
            finish_reason: null,
            logprobs: null,
          },
        ],
      };
      yield {
        id: 'chunk-3',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls', logprobs: null }],
      };
    }

    it('streams text through onTextDelta and returns an assembled message', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(createTextStream());
      const deltas: string[] = [];

      const result = await provider.chat(messages, {
        model: 'gpt-4',
        onTextDelta: (delta) => deltas.push(delta),
      });

      expect(deltas).toEqual(['Hello', ' world']);
      expect(result.content).toBe('Hello world');
      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4', stream: true }),
      );
    });

    it('carries the server-returned request ID onto the assembled chat() message when withResponse is available', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      const stream = createTextStream();
      client.chat.completions.create.mockReturnValue({
        then: (resolve: (value: unknown) => void) => resolve(stream),
        withResponse: async () => ({ data: stream, request_id: 'req_assembly_1' }),
      });

      const { states, onSettlement } = statements();
      const result = await provider.chat(messages, {
        model: 'gpt-4',
        onTextDelta: () => {},
        onSettlement,
      });

      expectNoUsage(result);
      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_assembly_1');
    });

    async function* createUsageStream() {
      yield {
        id: 'chunk-1',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: null, logprobs: null }],
      };
      yield {
        id: 'chunk-2',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop', logprobs: null }],
      };
      yield {
        id: 'chunk-usage',
        object: 'chat.completion.chunk',
        created: Date.now(),
        model: 'gpt-4',
        choices: [],
        usage: { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 },
      };
    }

    function getCreateMock(provider: OpenAIProvider): ReturnType<typeof vi.fn> {
      return (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client.chat.completions.create;
    }

    it('sends stream_options include_usage on streaming requests', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      getCreateMock(provider).mockResolvedValue(createTextStream());

      await provider.chat([createUserMessage('Hello')], { model: 'gpt-4', onTextDelta: () => {} });

      expect(getCreateMock(provider)).toHaveBeenCalledWith(
        expect.objectContaining({ stream: true, stream_options: { include_usage: true } }),
      );
    });

    it('omits stream_options when includeStreamUsage is false', async () => {
      const provider = new OpenAIProvider({
        apiKey: 'sk-test',
        apiSurface: 'chat-completions',
        includeStreamUsage: false,
      });
      getCreateMock(provider).mockResolvedValue(createTextStream());

      await provider.chat([createUserMessage('Hello')], { model: 'gpt-4', onTextDelta: () => {} });

      const params = getCreateMock(provider).mock.calls[0]?.[0] as Record<string, unknown>;
      expect(params['stream']).toBe(true);
      expect(params['stream_options']).toBeUndefined();
    });

    it('does not send stream_options on non-streaming requests', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      getCreateMock(provider).mockResolvedValue({
        id: 'r',
        object: 'chat.completion',
        created: 0,
        model: 'gpt-4',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      });

      await provider.chat([createUserMessage('Hello')], { model: 'gpt-4' });

      const params = getCreateMock(provider).mock.calls[0]?.[0] as Record<string, unknown>;
      expect(params['stream']).toBeUndefined();
      expect(params['stream_options']).toBeUndefined();
    });

    it('states the usage of the final usage chunk and leaves the assembled message without it', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      getCreateMock(provider).mockResolvedValue(createUsageStream());

      const { states, onSettlement } = statements();
      const result = await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4',
        onTextDelta: () => {},
        onSettlement,
      });

      expectNoUsage(result);
      expect(states).toHaveLength(1);
      expect(states[0]?.usage).toEqual({
        promptTokens: 123,
        completionTokens: 45,
        totalTokens: 168,
      });
    });

    it('emits ordered native Chat Completions stream chunks', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(createTextStream());
      const events: IProviderNativeRawPayloadEvent[] = [];

      await provider.chat([createUserMessage('Hello')], {
        model: 'gpt-4',
        onTextDelta: vi.fn(),
        onProviderNativeRawPayload: (event) => events.push(event),
      });

      expect(events.map((event) => event.payloadKind)).toEqual([
        'request',
        'stream_event',
        'stream_event',
        'stream_event',
      ]);
      expect(
        events
          .filter((event) => event.payloadKind === 'stream_event')
          .map((event) => event.sequence),
      ).toEqual([0, 1, 2]);
    });

    it('streams through the provider-level onTextDelta callback when configured by Session', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(createTextStream());
      const deltas: string[] = [];
      provider.onTextDelta = (delta) => deltas.push(delta);

      const result = await provider.chat(messages, {
        model: 'gpt-4',
      });

      expect(deltas).toEqual(['Hello', ' world']);
      expect(result.content).toBe('Hello world');
      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4', stream: true }),
      );
    });

    it('assembles streaming tool-call deltas before returning', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Weather in Seoul')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(createToolCallStream());

      const result = await provider.chat(messages, {
        model: 'gpt-4',
        tools: [
          {
            name: 'get_weather',
            description: 'Get weather',
            parameters: { type: 'object' as const, properties: { city: { type: 'string' } } },
          },
        ],
        onTextDelta: vi.fn(),
      });

      const assistant = result as TUniversalMessage & {
        toolCalls: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
      expect(assistant.content).toBe('');
      expect(assistant.toolCalls).toEqual([
        {
          id: 'call_weather',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"Seoul"}' },
        },
      ]);
    });

    it('passes AbortSignal to the streaming request used by chat', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [createUserMessage('Hello')];
      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue(createTextStream());
      const controller = new AbortController();

      await provider.chat(messages, {
        model: 'gpt-4',
        onTextDelta: vi.fn(),
        signal: controller.signal,
      });

      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ stream: true }),
        { signal: controller.signal },
      );
    });
  });

  describe('validateMessages', () => {
    it('should accept valid messages', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [
        createSystemMessage('System'),
        createUserMessage('User'),
      ];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'OK', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      // Should not throw
      await expect(provider.chat(messages, { model: 'gpt-4' })).resolves.toBeDefined();
    });

    it('should accept assistant message with empty content and tool calls', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [
        createUserMessage('Calculate'),
        {
          id: 'msg-2',
          state: 'complete' as const,
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'calc', arguments: '{}' },
            },
          ],
          timestamp: new Date(),
        },
        {
          id: 'msg-3',
          state: 'complete' as const,
          role: 'tool',
          content: '42',
          toolCallId: 'call_1',
          name: 'calc',
          timestamp: new Date(),
        },
      ];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '42', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      // Should not throw
      await expect(provider.chat(messages, { model: 'gpt-4' })).resolves.toBeDefined();
    });
  });

  describe('message conversion (private convertToOpenAIMessages)', () => {
    it('should convert assistant message with empty content and tool calls to null content', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [
        createUserMessage('Hi'),
        {
          id: 'msg-2',
          state: 'complete' as const,
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'fn', arguments: '{}' },
            },
          ],
          timestamp: new Date(),
        },
      ];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'OK', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      await provider.chat(messages, { model: 'gpt-4' });

      const apiMessages = client.chat.completions.create.mock.calls[0][0].messages;
      // Assistant message with tool calls and empty content should have null content
      const assistantMsg = apiMessages.find((m: { role: string }) => m.role === 'assistant');
      expect(assistantMsg.content).toBeNull();
    });

    it('should convert regular assistant message content to string', async () => {
      const provider = new OpenAIProvider({ apiKey: 'sk-test', apiSurface: 'chat-completions' });
      const messages: TUniversalMessage[] = [
        createUserMessage('Hi'),
        {
          id: 'msg-2',
          state: 'complete' as const,
          role: 'assistant',
          content: 'Hello!',
          timestamp: new Date(),
        },
      ];

      const client = (
        provider as unknown as {
          client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } };
        }
      ).client;
      client.chat.completions.create.mockResolvedValue({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'gpt-4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'OK', refusal: null },
            finish_reason: 'stop',
            logprobs: null,
          },
        ],
      });

      await provider.chat(messages, { model: 'gpt-4' });

      const apiMessages = client.chat.completions.create.mock.calls[0][0].messages;
      const assistantMsg = apiMessages.find((m: { role: string }) => m.role === 'assistant');
      expect(assistantMsg.content).toBe('Hello!');
    });
  });
});
