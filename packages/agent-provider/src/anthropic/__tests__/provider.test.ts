import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConfigurationError } from '@robota-sdk/agent-core';
import type {
  TUniversalMessage,
  IChatOptions,
  IToolSchema,
  IExecutor,
  IAssistantMessage,
  IProviderNativeRawPayloadEvent,
  IProviderCallStatement,
} from '@robota-sdk/agent-core';

// Mock the @anthropic-ai/sdk module
vi.mock('@anthropic-ai/sdk', () => {
  const MockAnthropic = vi.fn().mockImplementation(function () {
    return {
      messages: {
        create: vi.fn(),
      },
    };
  });
  return { default: MockAnthropic };
});

import Anthropic from '@anthropic-ai/sdk';
import { ANTHROPIC_API_KEY_REQUIREMENT } from '../api-key-requirement.js';
import { AnthropicProvider } from '../provider';
import type { IAnthropicProviderOptions } from '../types';

// Helper: build a minimal Anthropic text response
function makeTextResponse(text: string, model = 'claude-3-opus-20240229'): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    content: [{ type: 'text', text }],
    model,
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 20 },
  } as Anthropic.Message;
}

// Helper: build a tool_use response
function makeToolUseResponse(
  toolId: string,
  name: string,
  input: Record<string, unknown>,
): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    content: [
      {
        type: 'tool_use',
        id: toolId,
        name,
        input,
      },
    ],
    model: 'claude-sonnet-4-6',
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 15, output_tokens: 25 },
  } as unknown as Anthropic.Message;
}

/**
 * Convert a makeTextResponse/makeToolUseResponse result into an async iterable
 * of streaming events, matching the shape that chatWithStreaming expects.
 */
function makeStreamEvents(response: Anthropic.Message): AsyncIterable<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [
    {
      type: 'message_start',
      message: {
        usage: { input_tokens: response.usage.input_tokens, output_tokens: 0 },
        model: response.model,
      },
    },
  ];

  let blockIndex = 0;
  for (const block of response.content) {
    if (block.type === 'text') {
      events.push({
        type: 'content_block_start',
        index: blockIndex,
        content_block: { type: 'text' },
      });
      events.push({
        type: 'content_block_delta',
        index: blockIndex,
        delta: { type: 'text_delta', text: (block as Anthropic.TextBlock).text },
      });
      events.push({ type: 'content_block_stop', index: blockIndex });
      blockIndex++;
    } else if (block.type === 'tool_use') {
      const toolBlock = block as unknown as { id: string; name: string; input: unknown };
      events.push({
        type: 'content_block_start',
        index: blockIndex,
        content_block: { type: 'tool_use', id: toolBlock.id, name: toolBlock.name, input: {} },
      });
      events.push({
        type: 'content_block_delta',
        index: blockIndex,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolBlock.input) },
      });
      events.push({ type: 'content_block_stop', index: blockIndex });
      blockIndex++;
    }
  }

  events.push({
    type: 'message_delta',
    delta: { stop_reason: response.stop_reason },
    usage: { output_tokens: response.usage.output_tokens },
  });
  events.push({ type: 'message_stop' });

  return {
    async *[Symbol.asyncIterator]() {
      for (const event of events) {
        yield event;
      }
    },
  };
}

describe('AnthropicProvider', () => {
  let mockClient: { baseURL: string; messages: { create: ReturnType<typeof vi.fn> } };

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient = {
      baseURL: 'https://api.anthropic.com',
      messages: {
        create: vi.fn(),
      },
    };
  });

  // ── Constructor ──────────────────────────────────────────────

  describe('constructor', () => {
    it('should accept a pre-built client', () => {
      const provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      expect(provider.name).toBe('anthropic');
      expect(provider.version).toBe('1.0.0');
    });

    it('should create a client from apiKey', () => {
      const provider = new AnthropicProvider({ apiKey: 'sk-ant-test' });
      expect(provider).toBeDefined();
      expect(Anthropic).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-ant-test' }));
    });

    it('rejects a setup-token without disclosing it or constructing an SDK client', () => {
      const apiKey = ['  SK', 'ANT', 'OAT01', 'private-fixture  '].join('-');
      expect(() => new AnthropicProvider({ apiKey })).toThrow(
        new ConfigurationError(ANTHROPIC_API_KEY_REQUIREMENT.incompatible.message),
      );
      expect(Anthropic).not.toHaveBeenCalled();
    });

    it('leaves authentication to an injected client when an unused key is present', () => {
      const apiKey = ['sk', 'ant', 'oat01', 'unused'].join('-');
      new AnthropicProvider({ client: mockClient as unknown as Anthropic, apiKey });
      expect(Anthropic).not.toHaveBeenCalled();
    });

    it('should pass timeout and baseURL when creating client from apiKey', () => {
      new AnthropicProvider({
        apiKey: 'custom-gateway-key',
        timeout: 5000,
        baseURL: 'https://custom.api',
      });
      expect(Anthropic).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: 'custom-gateway-key',
          timeout: 5000,
          baseURL: 'https://custom.api',
        }),
      );
    });

    it('should accept an executor without apiKey or client', () => {
      const executor: IExecutor = {
        executeChat: vi.fn(),
        executeChatStream: vi.fn(),
        supportsTools: () => true,
        validateConfig: () => true,
        name: 'mock-executor',
        version: '1.0.0',
      };
      const provider = new AnthropicProvider({ executor });
      expect(provider).toBeDefined();
      expect(provider.effortTable()).toBeUndefined();
    });

    it('should throw when no client, apiKey, or executor is provided', () => {
      expect(() => new AnthropicProvider({} as IAnthropicProviderOptions)).toThrow(
        'Either Anthropic client, apiKey, or executor is required',
      );
    });
  });

  // ── validateConfig ───────────────────────────────────────────

  describe('validateConfig', () => {
    it('should return true when client and apiKey are present', () => {
      const provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
        apiKey: 'sk-ant-test',
      });
      expect(provider.validateConfig()).toBe(true);
    });

    it('should return false when apiKey is missing', () => {
      const provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      expect(provider.validateConfig()).toBe(false);
    });
  });

  // ── supportsTools ────────────────────────────────────────────

  describe('supportsTools', () => {
    it('should return true', () => {
      const provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      expect(provider.supportsTools()).toBe(true);
    });
  });

  describe('capabilities', () => {
    it('reports server web search support and how it is switched on', () => {
      const provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });

      expect(provider.getCapabilities().nativeWebTools.webSearch).toEqual({
        supported: true,
        enabled: false,
        source: 'anthropic-messages',
        reason:
          'Set the provider profile option nativeWebTools.webSearch to true (constructor option enableWebTools).',
      });
      expect(provider.enableWebTools).toBe(false);

      const searching = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
        enableWebTools: true,
      });

      expect(searching.enableWebTools).toBe(true);
      expect(searching.getCapabilities().nativeWebTools).toEqual({
        webSearch: { supported: true, enabled: true, source: 'anthropic-messages' },
        webFetch: {
          supported: false,
          enabled: false,
          source: 'anthropic-messages',
          reason: 'Anthropic provider exposes server web search only.',
        },
      });
    });
  });

  it('omits configured hosted web search for toolChoice none in direct and streaming requests', async () => {
    const provider = new AnthropicProvider({
      client: mockClient as unknown as Anthropic,
      enableWebTools: true,
    });
    const messages: TUniversalMessage[] = [
      {
        id: 'no-tools-input',
        role: 'user',
        content: 'hello',
        state: 'complete',
        timestamp: new Date(),
      },
    ];
    mockClient.messages.create
      .mockResolvedValueOnce(makeStreamEvents(makeTextResponse('ok')))
      .mockResolvedValueOnce(makeStreamEvents(makeTextResponse('ok')));

    await provider.chat(messages, {
      model: 'claude-sonnet-4-6',
      nativeWebTools: { webSearch: true },
      toolChoice: 'none',
    });
    for await (const _chunk of provider.chatStream(messages, {
      model: 'claude-sonnet-4-6',
      nativeWebTools: { webSearch: true },
      toolChoice: 'none',
    })) {
      /* consume */
    }

    expect(mockClient.messages.create).toHaveBeenCalledTimes(2);
    expect(mockClient.messages.create.mock.calls[0]?.[0]?.tools).toBeUndefined();
    expect(mockClient.messages.create.mock.calls[1]?.[0]?.tools).toBeUndefined();
  });

  // ── dispose ──────────────────────────────────────────────────

  describe('dispose', () => {
    it('should resolve without error', async () => {
      const provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      await expect(provider.dispose()).resolves.toBeUndefined();
    });
  });

  // ── chat() — validation ─────────────────────────────────────

  describe('chat — validation', () => {
    let provider: AnthropicProvider;

    beforeEach(() => {
      provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
    });

    it('should throw when messages is not an array', async () => {
      await expect(
        provider.chat('not-an-array' as unknown as TUniversalMessage[], {}),
      ).rejects.toThrow('Messages must be an array');
    });

    it('should throw when messages array is empty', async () => {
      await expect(provider.chat([], {})).rejects.toThrow('Messages array cannot be empty');
    });

    it('should throw when a message has an invalid role', async () => {
      const messages = [{ role: 'invalid', content: 'hi' }] as unknown as TUniversalMessage[];
      await expect(provider.chat(messages, {})).rejects.toThrow('Invalid message role: invalid');
    });

    it('should throw when model is not specified', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hello',
          timestamp: new Date(),
        },
      ];
      await expect(provider.chat(messages, {})).rejects.toThrow(
        'Model is required in chat options',
      );
    });
  });

  // ── chat() — direct execution ───────────────────────────────

  describe('chat — direct execution', () => {
    let provider: AnthropicProvider;

    beforeEach(() => {
      provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
    });

    it('should send correct request params and return text response', async () => {
      const apiResponse = makeTextResponse('Hello there!');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const states: IProviderCallStatement[] = [];
      const options: IChatOptions = {
        model: 'claude-sonnet-4-6',
        maxTokens: 1024,
        onSettlement: (statement) => states.push(statement),
      };

      const result = await provider.chat(messages, options);

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'claude-sonnet-4-6',
          max_tokens: 1024,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: 'Hi', cache_control: { type: 'ephemeral' } }],
            },
          ],
        }),
        undefined,
      );
      expect(result.role).toBe('assistant');
      expect(result.content).toBe('Hello there!');
      expect(result.metadata).toBeDefined();
      expect(result.metadata).not.toHaveProperty('inputTokens');
      expect(result.metadata).not.toHaveProperty('outputTokens');
      expect(states).toHaveLength(1);
      expect(states[0]?.usage).toMatchObject({ promptTokens: 10, completionTokens: 20 });
    });

    it('states the server-returned request ID when withResponse is available, never on the reply', async () => {
      const stream = makeStreamEvents(makeTextResponse('Hello there!'));
      mockClient.messages.create.mockReturnValue({
        then: (resolve: (value: unknown) => void) => resolve(stream),
        withResponse: async () => ({ data: stream, request_id: 'req_abc123' }),
      });

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const states: IProviderCallStatement[] = [];
      const result = await provider.chat(messages, {
        model: 'claude-sonnet-4-6',
        onSettlement: (statement) => states.push(statement),
      });

      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_abc123');
      expect(result.metadata).not.toHaveProperty('providerRequestId');
    });

    it('never fabricates a request ID when the client has no withResponse (older SDK or test double)', async () => {
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const states: IProviderCallStatement[] = [];
      await provider.chat(messages, {
        model: 'claude-sonnet-4-6',
        onSettlement: (statement) => states.push(statement),
      });

      expect(states).toHaveLength(1);
      expect(states[0]).not.toHaveProperty('requestId');
    });

    it('merges a verified effort control with output_config.format and reports it', async () => {
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));
      const outcomes: unknown[] = [];

      await provider.chat(
        [
          {
            id: 'msg-effort',
            state: 'complete' as const,
            role: 'user',
            content: 'Return a result',
            timestamp: new Date(),
          },
        ],
        {
          model: 'claude-sonnet-4-6',
          effort: 'max',
          responseFormat: {
            type: 'json_schema',
            name: 'result',
            schema: { type: 'object', properties: { answer: { type: 'string' } } },
          },
          onModelEffortOutcome: (outcome) => outcomes.push(outcome),
        },
      );

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({
          output_config: expect.objectContaining({
            effort: 'max',
            format: expect.objectContaining({ type: 'json_schema' }),
          }),
        }),
        undefined,
      );
      expect(outcomes).toEqual([
        expect.objectContaining({
          resolution: expect.objectContaining({ selection: 'max', effective: 'max' }),
          nativeControl: { state: 'sent', id: 'output_config.effort' },
          providerDispatch: { state: 'sent' },
        }),
      ]);
    });

    it('sends a verified effort control for a Claude 5 model and reports it', async () => {
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));
      const outcomes: unknown[] = [];

      await provider.chat(
        [
          {
            id: 'msg-effort-5',
            state: 'complete' as const,
            role: 'user',
            content: 'Think hard',
            timestamp: new Date(),
          },
        ],
        {
          model: 'claude-haiku-5-5',
          effort: 'xhigh',
          onModelEffortOutcome: (outcome) => outcomes.push(outcome),
        },
      );

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({
          output_config: expect.objectContaining({ effort: 'xhigh' }),
        }),
        undefined,
      );
      expect(outcomes).toEqual([
        expect.objectContaining({
          resolution: expect.objectContaining({ selection: 'xhigh', effective: 'xhigh' }),
          nativeControl: { state: 'sent', id: 'output_config.effort' },
          providerDispatch: { state: 'sent' },
        }),
      ]);
    });

    it('custom endpoints omit unverified effort and expose not-applied', async () => {
      mockClient.baseURL = 'https://gateway.example/v1';
      const gatewayProvider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));
      const outcomes: unknown[] = [];

      await gatewayProvider.chat(
        [
          {
            id: 'msg-effort-gateway',
            state: 'complete' as const,
            role: 'user',
            content: 'Return a result',
            timestamp: new Date(),
          },
        ],
        {
          model: 'claude-sonnet-4-6',
          effort: 'high',
          onModelEffortOutcome: (outcome) => outcomes.push(outcome),
        },
      );

      const request = mockClient.messages.create.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(request['output_config']).toBeUndefined();
      expect(outcomes).toEqual([
        expect.objectContaining({
          resolution: expect.objectContaining({ effective: null, disposition: 'not-applied' }),
          nativeControl: { state: 'omitted', reason: 'model-effort-not-applied' },
          providerDispatch: { state: 'sent' },
        }),
      ]);
    });

    it('maps json_schema responseFormat onto output_config.format', async () => {
      const apiResponse = makeTextResponse('{"title": "ok"}');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Report please',
          timestamp: new Date(),
        },
      ];
      const schema = {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      };
      await provider.chat(messages, {
        model: 'claude-sonnet-4-6',
        responseFormat: { type: 'json_schema', name: 'report', schema },
      });

      // Anthropic requires closed-world objects: additionalProperties is forced false.
      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({
          output_config: {
            format: {
              type: 'json_schema',
              schema: {
                type: 'object',
                properties: { title: { type: 'string' } },
                required: ['title'],
                additionalProperties: false,
              },
            },
          },
        }),
        undefined,
      );
    });

    it('closes objects inside an anyOf branch too', async () => {
      // The seam spreads each node, so before this a union member survived unrecursed and every
      // object inside a branch reached Anthropic open -- the exact thing this seam exists to
      // prevent, reached by the one route it did not walk.
      const apiResponse = makeTextResponse('{"choice": "a"}');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Choose',
          timestamp: new Date(),
        },
      ];
      const schema = {
        type: 'object',
        properties: {
          choice: {
            anyOf: [
              { type: 'string' },
              { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] },
            ],
          },
        },
        required: ['choice'],
      };
      await provider.chat(messages, {
        model: 'claude-sonnet-4-6',
        responseFormat: { type: 'json_schema', name: 'choice', schema },
      });

      const params = mockClient.messages.create.mock.calls[0][0] as {
        output_config: { format: { schema: Record<string, unknown> } };
      };
      const sent = params.output_config.format.schema;
      const branches = (sent['properties'] as Record<string, { anyOf: Record<string, unknown>[] }>)[
        'choice'
      ]?.anyOf;
      expect(branches?.[1]?.['additionalProperties']).toBe(false);
      // The string branch is not an object node, so nothing is forced onto it.
      expect(branches?.[0]?.['additionalProperties']).toBeUndefined();
      expect(sent['additionalProperties']).toBe(false);
    });

    it('leaves out the bounds output_config.format answers with a 400', async () => {
      const apiResponse = makeTextResponse('{"title": "ok"}');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Report please',
          timestamp: new Date(),
        },
      ];
      const schema = {
        type: 'object',
        minProperties: 1,
        maxProperties: 9,
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 80, pattern: '^T' },
          score: { type: 'integer', minimum: 0, maximum: 9 },
          tags: {
            type: 'array',
            items: { type: 'string', maxLength: 8 },
            minItems: 1,
            maxItems: 5,
          },
        },
        required: ['title'],
      };
      await provider.chat(messages, {
        model: 'claude-sonnet-4-6',
        responseFormat: { type: 'json_schema', name: 'report', schema },
      });

      const params = mockClient.messages.create.mock.calls[0][0] as {
        output_config: { format: { schema: Record<string, unknown> } };
      };
      expect(params.output_config.format.schema).toEqual({
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', pattern: '^T' },
          score: { type: 'integer' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['title'],
      });
    });

    it('omits output_config for non-json_schema response formats', async () => {
      const apiResponse = makeTextResponse('plain');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      const params = mockClient.messages.create.mock.calls[0][0] as Record<string, unknown>;
      expect(params).not.toHaveProperty('output_config');
    });

    it('emits native Anthropic request and ordered stream event payloads', async () => {
      const apiResponse = makeTextResponse('Hello there!');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));
      const events: IProviderNativeRawPayloadEvent[] = [];

      await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete' as const,
            role: 'user',
            content: 'Hi',
            timestamp: new Date(),
          },
        ],
        {
          model: 'claude-sonnet-4-6',
          onProviderNativeRawPayload: (event) => events.push(event),
        },
      );

      expect(events[0]).toEqual(
        expect.objectContaining({
          provider: 'anthropic',
          apiSurface: 'anthropic-messages',
          payloadKind: 'request',
          payload: expect.objectContaining({ model: 'claude-sonnet-4-6', stream: true }),
        }),
      );
      expect(events.slice(1).map((event) => event.payloadKind)).toEqual([
        'stream_event',
        'stream_event',
        'stream_event',
        'stream_event',
        'stream_event',
        'stream_event',
      ]);
      expect(events.slice(1).map((event) => event.sequence)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('should use model maxOutput when maxTokens is not specified', async () => {
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      // claude-sonnet-4-6 states maxOutput: 128000 in the Anthropic model rows
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ max_tokens: 128000 }),
        undefined,
      );
    });

    it('refuses a model with no known maximum output before any request', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      await expect(provider.chat(messages, { model: 'unknown-model' })).rejects.toThrow(
        /unknown-model.*maxTokens.*options\.models/,
      );
      expect(mockClient.messages.create).not.toHaveBeenCalled();
    });

    it('should include temperature when specified', async () => {
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6', temperature: 0.5 });

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ temperature: 0.5 }),
        undefined,
      );
    });

    it('should include tools in Anthropic format when specified', async () => {
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));

      const tools: IToolSchema[] = [
        {
          name: 'get_weather',
          description: 'Get the weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
        },
      ];
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Weather?',
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6', tools });

      const callArgs = mockClient.messages.create.mock.calls[0][0];
      expect(callArgs.tools).toEqual([
        {
          name: 'get_weather',
          description: 'Get the weather',
          input_schema: { type: 'object', properties: { city: { type: 'string' } } },
        },
      ]);
    });

    it('should handle tool_use response', async () => {
      const apiResponse = makeToolUseResponse('call_1', 'get_weather', { city: 'Seoul' });
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(apiResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Weather in Seoul',
          timestamp: new Date(),
        },
      ];
      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      expect(result.role).toBe('assistant');
      expect(result.content).toBe('');
      const assistantResult = result as IAssistantMessage;
      expect(assistantResult.toolCalls).toHaveLength(1);
      expect(assistantResult.toolCalls![0]).toEqual({
        id: 'call_1',
        type: 'function',
        function: {
          name: 'get_weather',
          arguments: JSON.stringify({ city: 'Seoul' }),
        },
      });
    });

    it('should return empty content when streaming response has no content blocks', async () => {
      // With always-streaming, empty content just returns empty string (no throw)
      const emptyResponse = {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      } as unknown as Anthropic.Message;
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(emptyResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });
      expect(result.role).toBe('assistant');
      expect(result.content).toBe('');
    });

    it('should skip unsupported content types and return empty content', async () => {
      // With streaming, unsupported block types are simply ignored
      const weirdResponse = {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'image', data: 'base64...' }],
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      } as unknown as Anthropic.Message;
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(weirdResponse));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });
      expect(result.role).toBe('assistant');
      expect(result.content).toBe('');
    });

    it('should include stopReason in metadata when stop_reason is present', async () => {
      const response = makeTextResponse('done');
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(response));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });
      expect(result.metadata?.stopReason).toBe('end_turn');
    });

    it('should omit stopReason from metadata when stop_reason is null', async () => {
      const response = makeTextResponse('done');
      (response as unknown as Record<string, unknown>).stop_reason = null;
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(response));

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });
      expect(result.metadata?.stopReason).toBeUndefined();
    });
  });

  // ── chat() — message conversion ─────────────────────────────

  describe('chat — message format conversion', () => {
    let provider: AnthropicProvider;

    beforeEach(() => {
      provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      mockClient.messages.create.mockResolvedValue(makeStreamEvents(makeTextResponse('ok')));
    });

    it('should convert user messages', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hello',
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      const sentMessages = mockClient.messages.create.mock.calls[0][0].messages;
      expect(sentMessages).toEqual([
        {
          role: 'user',
          content: [{ type: 'text', text: 'Hello', cache_control: { type: 'ephemeral' } }],
        },
      ]);
    });

    it('should extract system messages to system parameter', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'system',
          content: 'You are helpful',
          timestamp: new Date(),
        },
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      const params = mockClient.messages.create.mock.calls[0][0];
      expect(params.system).toEqual([
        { type: 'text', text: 'You are helpful', cache_control: { type: 'ephemeral' } },
      ]);
      expect(params.messages).toEqual([
        {
          role: 'user',
          content: [{ type: 'text', text: 'Hi', cache_control: { type: 'ephemeral' } }],
        },
      ]);
    });

    it('should convert assistant messages with toolCalls to content blocks', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
        {
          id: 'msg-2',
          state: 'complete' as const,
          role: 'assistant',
          content: '',
          timestamp: new Date(),
          toolCalls: [
            {
              id: 'call_1',
              type: 'function' as const,
              function: {
                name: 'get_weather',
                arguments: JSON.stringify({ city: 'Tokyo' }),
              },
            },
          ],
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      const sentMessages = mockClient.messages.create.mock.calls[0][0].messages;
      expect(sentMessages[1]).toEqual({
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'call_1',
            name: 'get_weather',
            input: { city: 'Tokyo' },
            cache_control: { type: 'ephemeral' },
          },
        ],
      });
    });

    it('should convert regular assistant messages as string content', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
        {
          id: 'msg-2',
          state: 'complete' as const,
          role: 'assistant',
          content: 'Hello!',
          timestamp: new Date(),
        },
        {
          id: 'msg-3',
          state: 'complete' as const,
          role: 'user',
          content: 'More',
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      const sentMessages = mockClient.messages.create.mock.calls[0][0].messages;
      expect(sentMessages[1]).toEqual({ role: 'assistant', content: 'Hello!' });
    });

    it('should default content to empty string when undefined', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: undefined as unknown as string,
          timestamp: new Date(),
        },
      ];
      await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      const sentMessages = mockClient.messages.create.mock.calls[0][0].messages;
      expect(sentMessages[0].content).toBe('');
    });
  });

  // ── chat() — executor delegation ────────────────────────────

  describe('chat — executor delegation', () => {
    it('should delegate to executor when configured', async () => {
      const expectedResponse: TUniversalMessage = {
        id: 'msg-1',
        state: 'complete' as const,
        role: 'assistant',
        content: 'From executor',
        timestamp: new Date(),
      };
      const executor: IExecutor = {
        executeChat: vi.fn().mockResolvedValue({ message: expectedResponse }),
        executeChatStream: vi.fn(),
        supportsTools: () => true,
        validateConfig: () => true,
        name: 'mock-executor',
        version: '1.0.0',
      };

      const provider = new AnthropicProvider({ executor });
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });
      expect(result).toBe(expectedResponse);
      expect(executor.executeChat).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
        }),
      );
    });

    it('should propagate executor errors', async () => {
      const executor: IExecutor = {
        executeChat: vi.fn().mockRejectedValue(new Error('executor failed')),
        executeChatStream: vi.fn(),
        supportsTools: () => true,
        validateConfig: () => true,
        name: 'mock-executor',
        version: '1.0.0',
      };

      const provider = new AnthropicProvider({ executor });
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      await expect(provider.chat(messages, { model: 'claude-sonnet-4-6' })).rejects.toThrow(
        'executor failed',
      );
    });
  });

  // ── chatStream() — validation ───────────────────────────────

  describe('chatStream — validation', () => {
    let provider: AnthropicProvider;

    beforeEach(() => {
      provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
    });

    it('should throw when messages array is empty', async () => {
      const gen = provider.chatStream([], { model: 'claude-sonnet-4-6' });
      await expect(gen[Symbol.asyncIterator]().next()).rejects.toThrow(
        'Messages array cannot be empty',
      );
    });

    it('should throw when model is not specified', async () => {
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const gen = provider.chatStream(messages, {});
      await expect(gen[Symbol.asyncIterator]().next()).rejects.toThrow(
        'Model is required in chat options',
      );
    });
  });

  // ── chatStream() — direct execution ─────────────────────────

  describe('chatStream — direct execution', () => {
    let provider: AnthropicProvider;

    beforeEach(() => {
      provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
    });

    it('should yield text_delta chunks as assistant messages', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } };
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: ' world' } };
      })();

      mockClient.messages.create.mockResolvedValue(asyncChunks);

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      const chunks: TUniversalMessage[] = [];
      for await (const chunk of provider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
      })) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(2);
      expect(chunks[0].role).toBe('assistant');
      expect(chunks[0].content).toBe('Hello');
      expect(chunks[1].content).toBe(' world');
    });

    it('should skip non-text-delta chunks', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'message_start', message: {} };
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
        yield { type: 'content_block_stop' };
        yield { type: 'message_stop' };
      })();

      mockClient.messages.create.mockResolvedValue(asyncChunks);

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      const chunks: TUniversalMessage[] = [];
      for await (const chunk of provider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
      })) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(1);
      expect(chunks[0].content).toBe('Hi');
    });

    it('states the server-returned request ID once for the stream and stamps no chunk', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: ' there' } };
      })();
      mockClient.messages.create.mockReturnValue({
        then: (resolve: (value: unknown) => void) => resolve(asyncChunks),
        withResponse: async () => ({ data: asyncChunks, request_id: 'req_stream_1' }),
      });

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      const states: IProviderCallStatement[] = [];
      const chunks: TUniversalMessage[] = [];
      for await (const chunk of provider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
        onSettlement: (statement) => states.push(statement),
      })) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(2);
      expect(
        chunks.every((chunk) => !chunk.metadata || !('providerRequestId' in chunk.metadata)),
      ).toBe(true);
      expect(states).toHaveLength(1);
      expect(states[0]?.requestId).toBe('req_stream_1');
    });

    it('never fabricates a request ID when the client has no withResponse (older SDK or test double)', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
      })();
      mockClient.messages.create.mockResolvedValue(asyncChunks);

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      const states: IProviderCallStatement[] = [];
      for await (const chunk of provider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
        onSettlement: (statement) => states.push(statement),
      })) {
        expect(chunk.metadata?.providerRequestId).toBeUndefined();
      }

      expect(states).toHaveLength(1);
      expect(states[0]).not.toHaveProperty('requestId');
    });

    it('should include temperature and tools in stream request', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } };
      })();
      mockClient.messages.create.mockResolvedValue(asyncChunks);

      const tools: IToolSchema[] = [
        {
          name: 'search',
          description: 'Search',
          parameters: { type: 'object', properties: {} },
        },
      ];
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      // Consume the stream
      for await (const _chunk of provider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
        temperature: 0.7,
        tools,
      })) {
        // just consume
      }

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({
          stream: true,
          temperature: 0.7,
          tools: expect.arrayContaining([expect.objectContaining({ name: 'search' })]),
        }),
      );
    });

    it('should include enabled server web search in stream request', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } };
      })();
      mockClient.messages.create.mockResolvedValue(asyncChunks);
      const searchingProvider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
        enableWebTools: true,
      });

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Search current docs',
          timestamp: new Date(),
        },
      ];

      for await (const _chunk of searchingProvider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
        nativeWebTools: { webSearch: true },
      })) {
        // just consume
      }

      expect(mockClient.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tools: expect.arrayContaining([
            expect.objectContaining({ name: 'web_search', type: 'web_search_20250305' }),
          ]),
        }),
      );
    });

    it('withholds server web search from a request that asks for it off', async () => {
      const asyncChunks = (async function* () {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } };
      })();
      mockClient.messages.create.mockResolvedValue(asyncChunks);
      const searchingProvider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
        enableWebTools: true,
      });

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Search current docs',
          timestamp: new Date(),
        },
      ];

      for await (const _chunk of searchingProvider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
        nativeWebTools: { webSearch: false, webFetch: false },
      })) {
        // just consume
      }

      const request = mockClient.messages.create.mock.calls.at(-1)?.[0] as { tools?: unknown[] };
      expect(JSON.stringify(request.tools ?? [])).not.toContain('web_search');
    });
  });

  // ── chatStream() — executor delegation ──────────────────────

  describe('chatStream — executor delegation', () => {
    it('should delegate streaming to executor when configured', async () => {
      const streamChunks: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'assistant',
          content: 'chunk1',
          timestamp: new Date(),
        },
        {
          id: 'msg-2',
          state: 'complete' as const,
          role: 'assistant',
          content: 'chunk2',
          timestamp: new Date(),
        },
      ];

      const executor: IExecutor = {
        executeChat: vi.fn(),
        executeChatStream: vi.fn().mockImplementation(async function* () {
          for (const c of streamChunks) {
            yield { kind: 'message', message: c };
          }
          yield { kind: 'terminal' };
        }),
        supportsTools: () => true,
        validateConfig: () => true,
        name: 'mock-executor',
        version: '1.0.0',
      };

      const provider = new AnthropicProvider({ executor });
      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];

      const collected: TUniversalMessage[] = [];
      for await (const chunk of provider.chatStream(messages, {
        model: 'claude-sonnet-4-6',
      })) {
        collected.push(chunk);
      }

      expect(collected).toHaveLength(2);
      expect(collected[0].content).toBe('chunk1');
    });
  });

  // ── chatStream() — no client available ──────────────────────

  describe('chatStream — no client', () => {
    it('should throw when neither client nor executor is provided', () => {
      expect(() => new AnthropicProvider({} as IAnthropicProviderOptions)).toThrow(
        'Either Anthropic client, apiKey, or executor is required',
      );
    });
  });

  // ── chat() — no client for direct path ──────────────────────

  describe('chat — no client for direct execution', () => {
    it('should throw when executor is not set and client is unavailable', async () => {
      expect(() => new AnthropicProvider({} as IAnthropicProviderOptions)).toThrow(
        'Either Anthropic client, apiKey, or executor is required',
      );
    });
  });

  // ── chatWithStreaming — content block parsing ──────────────

  describe('chatWithStreaming — content block parsing', () => {
    let provider: AnthropicProvider;
    let textDeltas: string[];

    beforeEach(() => {
      provider = new AnthropicProvider({
        client: mockClient as unknown as Anthropic,
      });
      textDeltas = [];
      provider.onTextDelta = (delta: string) => textDeltas.push(delta);
    });

    function makeStream(events: Array<Record<string, unknown>>) {
      return (async function* () {
        for (const e of events) yield e;
      })();
    }

    it('should parse text-only streaming response', async () => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'message_start',
            message: { usage: { input_tokens: 10, output_tokens: 0 }, model: 'test' },
          },
          { type: 'content_block_start', content_block: { type: 'text' } },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } },
          { type: 'content_block_delta', delta: { type: 'text_delta', text: ' world' } },
          { type: 'content_block_stop' },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 5 },
          },
        ]),
      );

      const messages: TUniversalMessage[] = [
        {
          id: 'msg-1',
          state: 'complete' as const,
          role: 'user',
          content: 'Hi',
          timestamp: new Date(),
        },
      ];
      const result = await provider.chat(messages, { model: 'claude-sonnet-4-6' });

      expect(result.content).toBe('Hello world');
      expect(textDeltas).toEqual(['Hello', ' world']);
      expect(result.metadata?.['stopReason']).toBe('end_turn');
    });

    it('should parse tool_use blocks in streaming', async () => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'message_start',
            message: { usage: { input_tokens: 10, output_tokens: 0 }, model: 'test' },
          },
          {
            type: 'content_block_start',
            content_block: { type: 'tool_use', id: 'call_1', name: 'Bash', input: {} },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '{"command":' },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '"ls"}' },
          },
          { type: 'content_block_stop' },
          {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use' },
            usage: { output_tokens: 10 },
          },
        ]),
      );

      const result = await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete' as const,
            role: 'user',
            content: 'list files',
            timestamp: new Date(),
          },
        ],
        { model: 'claude-sonnet-4-6' },
      );

      const msg = result as IAssistantMessage;
      expect(msg.toolCalls).toHaveLength(1);
      expect(msg.toolCalls?.[0]?.function.name).toBe('Bash');
      expect(JSON.parse(msg.toolCalls?.[0]?.function.arguments ?? '{}')).toEqual({
        command: 'ls',
      });
    });

    it('should parse server_tool_use (web_search) in streaming', async () => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'message_start',
            message: { usage: { input_tokens: 10, output_tokens: 0 }, model: 'test' },
          },
          {
            type: 'content_block_start',
            content_block: {
              type: 'server_tool_use',
              name: 'web_search',
            },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '{"query":"Next.js ' },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: 'latest"}' },
          },
          { type: 'content_block_stop' },
          {
            type: 'content_block_start',
            content_block: {
              type: 'web_search_tool_result',
              content: [
                {
                  type: 'web_search_result',
                  title: 'Next.js 16.2 Released',
                  url: 'https://nextjs.org/blog/16.2',
                },
                {
                  type: 'web_search_result',
                  title: 'Next.js GitHub',
                  url: 'https://github.com/vercel/next.js',
                },
              ],
            },
          },
          { type: 'content_block_stop' },
          { type: 'content_block_start', content_block: { type: 'text' } },
          {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Based on search results...' },
          },
          { type: 'content_block_stop' },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 20 },
          },
        ]),
      );

      const serverToolCalls: Array<{ name: string; input: Record<string, string> }> = [];
      provider.onServerToolUse = (name, input) => serverToolCalls.push({ name, input });

      const result = await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete' as const,
            role: 'user',
            content: 'search Next.js',
            timestamp: new Date(),
          },
        ],
        { model: 'claude-sonnet-4-6' },
      );

      // Should contain search label + results + answer text
      expect(result.content).toContain('Searching: "Next.js latest"');
      expect(result.content).toContain('Next.js 16.2 Released');
      expect(result.content).toContain('Based on search results...');
      const content = result.content ?? '';
      expect(content.indexOf('Searching:')).toBeLessThan(content.indexOf('Next.js 16.2 Released'));

      // onServerToolUse callback should have fired
      expect(serverToolCalls).toHaveLength(1);
      expect(serverToolCalls[0]?.name).toBe('web_search');
      expect(serverToolCalls[0]?.input.query).toBe('Next.js latest');

      // onTextDelta should have received search indicator
      expect(textDeltas.some((d) => d.includes('Searching'))).toBe(true);
    });

    it.each([
      ['no input', []],
      ['empty object', ['{}']],
      ['non-string query', ['{"query":42}']],
      ['malformed input', ['{"query":']],
    ])('uses a bare marker and empty query for %s', async (_case, fragments) => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'content_block_start',
            content_block: { type: 'server_tool_use', name: 'web_search' },
          },
          ...fragments.map((partial_json) => ({
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json },
          })),
          { type: 'content_block_stop' },
        ]),
      );
      const callbacks: Array<{ name: string; query: string }> = [];
      provider.onServerToolUse = (name, input) =>
        callbacks.push({ name, query: input.query ?? '' });
      const result = await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete',
            role: 'user',
            content: 'search',
            timestamp: new Date(),
          },
        ],
        { model: 'claude-sonnet-4-6' },
      );
      expect(result.content).toBe('\n🔍 [web_search]\n');
      expect(textDeltas).toEqual(['\n🔍 [web_search]\n']);
      expect(callbacks).toEqual([{ name: 'web_search', query: '' }]);
    });

    it('handles separate server searches without leaking arguments between blocks', async () => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'content_block_start',
            content_block: { type: 'server_tool_use', name: 'web_search' },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '{"query":"first"}' },
          },
          { type: 'content_block_stop' },
          {
            type: 'content_block_start',
            content_block: { type: 'server_tool_use', name: 'web_search' },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '{"query":"second"}' },
          },
          { type: 'content_block_stop' },
        ]),
      );
      const queries: string[] = [];
      provider.onServerToolUse = (_name, input) => queries.push(input.query ?? '');
      const result = await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete',
            role: 'user',
            content: 'search',
            timestamp: new Date(),
          },
        ],
        { model: 'claude-sonnet-4-6' },
      );
      expect(result.content).toBe('\n🔍 Searching: "first"\n\n🔍 Searching: "second"\n');
      expect(queries).toEqual(['first', 'second']);
    });

    it('should parse mixed text + tool_use + server_tool_use', async () => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'message_start',
            message: { usage: { input_tokens: 10, output_tokens: 0 }, model: 'test' },
          },
          { type: 'content_block_start', content_block: { type: 'text' } },
          {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Let me search and read.' },
          },
          { type: 'content_block_stop' },
          {
            type: 'content_block_start',
            content_block: {
              type: 'server_tool_use',
              name: 'web_search',
            },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '{"query":"test"}' },
          },
          { type: 'content_block_stop' },
          {
            type: 'content_block_start',
            content_block: {
              type: 'web_search_tool_result',
              content: [
                { type: 'web_search_result', title: 'Result 1', url: 'https://example.com' },
              ],
            },
          },
          { type: 'content_block_stop' },
          {
            type: 'content_block_start',
            content_block: { type: 'tool_use', id: 'call_2', name: 'Read', input: {} },
          },
          {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: '{"filePath":"test.ts"}' },
          },
          { type: 'content_block_stop' },
          {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use' },
            usage: { output_tokens: 30 },
          },
        ]),
      );

      const result = await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete' as const,
            role: 'user',
            content: 'search and read',
            timestamp: new Date(),
          },
        ],
        { model: 'claude-sonnet-4-6' },
      );

      // Text parts present
      expect(result.content).toContain('Let me search and read.');
      expect(result.content).toContain('Searching: "test"');
      expect(result.content).toContain('Result 1');

      // FunctionTool call present
      const msg = result as IAssistantMessage;
      expect(msg.toolCalls).toHaveLength(1);
      expect(msg.toolCalls?.[0]?.function.name).toBe('Read');
    });

    it('should handle empty streaming response', async () => {
      mockClient.messages.create.mockResolvedValue(
        makeStream([
          {
            type: 'message_start',
            message: { usage: { input_tokens: 5, output_tokens: 0 }, model: 'claude-sonnet-4-6' },
          },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 0 },
          },
        ]),
      );

      const result = await provider.chat(
        [
          {
            id: 'msg-1',
            state: 'complete' as const,
            role: 'user',
            content: 'empty',
            timestamp: new Date(),
          },
        ],
        { model: 'claude-sonnet-4-6' },
      );

      expect(result.content).toBe('');
      expect(textDeltas).toEqual([]);
    });
  });
});
