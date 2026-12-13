import { describe, expect, it, vi } from 'vitest';
import type OpenAI from 'openai';
import { OpenAICompatibleResponseParser } from './index';

describe('OpenAICompatibleResponseParser', () => {
  it('parses full chat completion responses into universal assistant messages', () => {
    const parser = new OpenAICompatibleResponseParser();
    const response: OpenAI.Chat.ChatCompletion = {
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: 'Visible answer',
            refusal: null,
          },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
      usage: {
        prompt_tokens: 3,
        completion_tokens: 4,
        total_tokens: 7,
      },
    };

    const result = parser.parseResponse(response);

    expect(result.role).toBe('assistant');
    if (result.role !== 'assistant') throw new Error('Expected assistant message');
    expect(result.content).toBe('Visible answer');
    expect(result).toHaveProperty('usage');
    const withUsage = result as unknown as {
      usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    };
    expect(withUsage.usage).toEqual({
      promptTokens: 3,
      completionTokens: 4,
      totalTokens: 7,
    });
    expect(result.metadata?.['finishReason']).toBe('stop');
    expect(result.metadata?.['usageProvenance']).toBe('complete');
  });

  function completionWithUsage(usage: OpenAI.CompletionUsage): OpenAI.Chat.ChatCompletion {
    return {
      id: 'chatcmpl-cached',
      object: 'chat.completion',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'answer', refusal: null },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
      usage,
    };
  }

  function usageOf(message: unknown): Record<string, number> | undefined {
    return (message as { usage?: Record<string, number> } | null)?.usage;
  }

  it('surfaces prompt_tokens_details.cached_tokens as cacheReadTokens on the message usage', () => {
    const parser = new OpenAICompatibleResponseParser();
    const result = parser.parseResponse(
      completionWithUsage({
        prompt_tokens: 1000,
        completion_tokens: 20,
        total_tokens: 1020,
        prompt_tokens_details: { cached_tokens: 800 },
      }),
    );

    expect(usageOf(result)).toEqual({
      promptTokens: 1000,
      completionTokens: 20,
      totalTokens: 1020,
      cacheReadTokens: 800,
    });
  });

  it('adds no cacheReadTokens when the usage carries no cached-token details', () => {
    const parser = new OpenAICompatibleResponseParser();
    const result = parser.parseResponse(
      completionWithUsage({ prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020 }),
    );

    expect(usageOf(result)).toBeDefined();
    expect(usageOf(result)).not.toHaveProperty('cacheReadTokens');
  });

  it('surfaces cached tokens from the final streamed usage chunk', () => {
    const parser = new OpenAICompatibleResponseParser();
    const result = parser.parseStreamingChunk({
      id: 'chunk-usage',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-model',
      choices: [],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 20,
        total_tokens: 1020,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    });

    expect(usageOf(result)).toMatchObject({ cacheReadTokens: 800 });
  });

  it('applies an injected provider-owned text tool-call projector to full responses', () => {
    const parser = new OpenAICompatibleResponseParser({
      toolCallTextProjector: {
        project: (text: string) => ({
          visibleText: text === 'provider native payload' ? '' : text,
          toolCalls:
            text === 'provider native payload'
              ? [
                  {
                    id: 'projected-call-1',
                    type: 'function' as const,
                    function: { name: 'InjectedTool', arguments: '{"value":"ok"}' },
                  },
                ]
              : [],
          removedToolCallText: text === 'provider native payload',
          ...(text === 'provider native payload' && { rawToolCallText: text }),
        }),
        flush: () => ({
          visibleText: '',
          toolCalls: [],
          removedToolCallText: false,
        }),
      },
    });
    const response: OpenAI.Chat.ChatCompletion = {
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: 'provider native payload',
            refusal: null,
          },
          finish_reason: 'tool_calls',
          logprobs: null,
        },
      ],
    };

    const result = parser.parseResponse(response);

    expect(result.content).toBe('');
    expect(result.metadata?.['toolCallTextProjected']).toBe(true);
    expect(result.metadata?.['rawToolCallText']).toBe('provider native payload');
    if (result.role !== 'assistant') throw new Error('Expected assistant message');
    expect(result.toolCalls).toEqual([
      {
        id: 'projected-call-1',
        type: 'function',
        function: { name: 'InjectedTool', arguments: '{"value":"ok"}' },
      },
    ]);
  });

  it('passes native tool calls through so core can return a normal tool-result error', () => {
    const parser = new OpenAICompatibleResponseParser();
    const response: OpenAI.Chat.ChatCompletion = {
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            refusal: null,
            tool_calls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'UndeclaredTool', arguments: '{}' },
              },
            ],
          },
          finish_reason: 'tool_calls',
          logprobs: null,
        },
      ],
    };

    const result = parser.parseResponse(response);

    if (result.role !== 'assistant') throw new Error('Expected assistant message');
    expect(result.toolCalls).toEqual([
      {
        id: 'call-1',
        type: 'function',
        function: { name: 'UndeclaredTool', arguments: '{}' },
      },
    ]);
  });

  it('preserves function calls and ignores unsupported custom calls in a mixed response', () => {
    const parser = new OpenAICompatibleResponseParser();
    const response: OpenAI.Chat.ChatCompletion = {
      id: 'chatcmpl-mixed-tools',
      object: 'chat.completion',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            refusal: null,
            tool_calls: [
              {
                id: 'custom-1',
                type: 'custom',
                custom: { name: 'UnsupportedGrammar', input: 'raw input' },
              },
              {
                id: 'function-1',
                type: 'function',
                function: { name: 'SupportedFunction', arguments: '{"value":1}' },
              },
            ],
          },
          finish_reason: 'tool_calls',
          logprobs: null,
        },
      ],
    };

    const result = parser.parseResponse(response);

    if (result.role !== 'assistant') throw new Error('Expected assistant message');
    expect(result.toolCalls).toEqual([
      {
        id: 'function-1',
        type: 'function',
        function: { name: 'SupportedFunction', arguments: '{"value":1}' },
      },
    ]);
  });

  it('applies text projection while parsing streaming chunks', () => {
    const parser = new OpenAICompatibleResponseParser({
      textProjector: (text) => text.replace('[hidden]', ''),
    });
    const chunk: OpenAI.Chat.ChatCompletionChunk = {
      id: 'chunk-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          delta: { content: '[hidden]Visible' },
          finish_reason: null,
          logprobs: null,
        },
      ],
    };

    const result = parser.parseStreamingChunk(chunk);

    expect(result?.content).toBe('Visible');
    expect(result?.metadata?.['isStreamChunk']).toBe(true);
  });

  function textCompletion(
    message: Record<string, unknown>,
    finishReason = 'stop',
  ): OpenAI.Chat.ChatCompletion {
    return {
      id: 'chatcmpl-extra',
      object: 'chat.completion',
      created: 1,
      model: 'local-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: null, refusal: null, ...message },
          finish_reason: finishReason,
          logprobs: null,
        },
      ],
    } as OpenAI.Chat.ChatCompletion;
  }

  function chunkWith(choice: Record<string, unknown> | undefined): OpenAI.Chat.ChatCompletionChunk {
    return {
      id: 'chunk-extra',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-model',
      choices: choice ? [{ index: 0, finish_reason: null, logprobs: null, ...choice }] : [],
    } as unknown as OpenAI.Chat.ChatCompletionChunk;
  }

  it('parses null content as an empty string and adds no usage when none is reported', () => {
    const result = new OpenAICompatibleResponseParser().parseResponse(textCompletion({}));
    expect(result.content).toBe('');
    expect(result).not.toHaveProperty('usage');
  });

  it('keeps every native tool call of a response in order', () => {
    const result = new OpenAICompatibleResponseParser().parseResponse(
      textCompletion(
        {
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'fn1', arguments: '{}' } },
            { id: 'call_2', type: 'function', function: { name: 'fn2', arguments: '{"x":1}' } },
          ],
        },
        'tool_calls',
      ),
    ) as { toolCalls: Array<{ id: string }> };
    expect(result.toolCalls.map((call) => call.id)).toEqual(['call_1', 'call_2']);
  });

  it('rejects a response without choices and logs the failure', () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), log: vi.fn() };
    const parser = new OpenAICompatibleResponseParser({ logger });
    expect(() =>
      parser.parseResponse({ ...textCompletion({}), choices: [] } as OpenAI.Chat.ChatCompletion),
    ).toThrow(
      'OpenAI-compatible response parsing failed: No choices found in OpenAI-compatible response',
    );
    expect(logger.error).toHaveBeenCalled();
  });

  it('parses a content chunk as an incomplete stream chunk', () => {
    const result = new OpenAICompatibleResponseParser().parseStreamingChunk(
      chunkWith({ delta: { content: 'Hi' } }),
    );
    expect(result?.content).toBe('Hi');
    expect(result?.metadata?.['isStreamChunk']).toBe(true);
    expect(result?.metadata?.['isComplete']).toBe(false);
  });

  it('returns nothing for a chunk without choices or usage', () => {
    expect(
      new OpenAICompatibleResponseParser().parseStreamingChunk(chunkWith(undefined)),
    ).toBeNull();
  });

  it('treats an empty or missing delta as empty text', () => {
    const parser = new OpenAICompatibleResponseParser();
    expect(parser.parseStreamingChunk(chunkWith({ delta: { content: '' } }))?.content).toBe('');
    expect(parser.parseStreamingChunk(chunkWith({ delta: {} }))?.content).toBe('');
  });

  it('marks a chunk complete on a stop or tool_calls finish reason', () => {
    const parser = new OpenAICompatibleResponseParser();
    for (const finish_reason of ['stop', 'tool_calls']) {
      const result = parser.parseStreamingChunk(
        chunkWith({ delta: { content: '' }, finish_reason }),
      );
      expect(result?.metadata?.['isComplete']).toBe(true);
    }
  });

  it('parses streamed tool-call deltas and fills absent fields with empty strings', () => {
    const parser = new OpenAICompatibleResponseParser();
    const full = parser.parseStreamingChunk(
      chunkWith({
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_s',
              type: 'function',
              function: { name: 'search', arguments: '{"q":1}' },
            },
          ],
        },
      }),
    ) as unknown as { toolCalls: Array<{ id: string; function: { name: string } }> };
    expect(full.toolCalls[0].id).toBe('call_s');
    expect(full.toolCalls[0].function.name).toBe('search');

    const bare = parser.parseStreamingChunk(
      chunkWith({ delta: { tool_calls: [{ index: 0 }] } }),
    ) as unknown as {
      toolCalls: Array<{ id: string; function: { name: string; arguments: string } }>;
    };
    expect(bare.toolCalls[0]).toEqual({
      id: '',
      type: 'function',
      function: { name: '', arguments: '' },
    });
  });

  it('rejects an unreadable chunk with a descriptive error and logs it', () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), log: vi.fn() };
    const parser = new OpenAICompatibleResponseParser({ logger });
    const bad = {
      choices: [
        {
          get delta(): never {
            throw new Error('Access error');
          },
          finish_reason: null,
        },
      ],
    } as unknown as OpenAI.Chat.ChatCompletionChunk;
    expect(() => parser.parseStreamingChunk(bad)).toThrow('OpenAI-compatible chunk parsing failed');
    expect(logger.error).toHaveBeenCalled();
  });
});
