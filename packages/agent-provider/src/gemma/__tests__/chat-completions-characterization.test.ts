/**
 * What a Gemma Chat Completions call sends and what its projected reply is, for fixed input: the
 * request body of each of the three call paths (one response, assembled stream, frame-by-frame
 * stream) and the reply projected from a wire response carrying reasoning text and a pseudo tool call.
 */
import { describe, expect, it, vi } from 'vitest';

import { GemmaProvider } from '../provider';

import type { IChatOptions, IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const MESSAGES: TUniversalMessage[] = [
  { id: 's1', role: 'system', content: 'Be brief.', state: 'complete', timestamp: new Date(0) },
  { id: 'u1', role: 'user', content: 'hello', state: 'complete', timestamp: new Date(0) },
];

const TOOL: IToolSchema = {
  name: 'DeclaredTool',
  description: 'Declared test tool',
  parameters: {
    type: 'object',
    properties: { prompt: { type: 'string' }, background: { type: 'boolean' } },
    required: ['prompt'],
  },
};

const OPTIONS: IChatOptions = {
  model: 'gemma-test',
  temperature: 0.2,
  maxTokens: 64,
  tools: [TOOL],
};

const WIRE_TEXT =
  '<|channel>thought\nhidden<channel|>Visible <|tool_call>call:DeclaredTool{prompt:<|"|>go<|"|>,background:true}<tool_call|>answer';

const RESPONSE = {
  id: 'chatcmpl-1',
  object: 'chat.completion',
  created: 1,
  model: 'gemma-test',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: WIRE_TEXT, refusal: null },
      finish_reason: 'stop',
      logprobs: null,
    },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
};

function chunk(content: string, finish: 'stop' | null = null): OpenAI.Chat.ChatCompletionChunk {
  return {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gemma-test',
    choices: [{ index: 0, delta: { content }, finish_reason: finish, logprobs: null }],
  };
}

const CHUNKS = [
  chunk('<|channel>thought\nhid'),
  chunk('den<channel|>Visible <|tool_call>call:Declared'),
  chunk('Tool{prompt:<|"|>go<|"|>,background:true}<tool_call|>ans'),
  chunk('wer', 'stop'),
];

async function* streamOf<T>(items: T[]): AsyncIterable<T> {
  for (const item of items) yield item;
}

function setup(reply: () => unknown): {
  provider: GemmaProvider;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn().mockImplementation(async () => reply());
  const client = { chat: { completions: { create } } } as unknown as OpenAI;
  return { provider: new GemmaProvider({ client }), create };
}

function redacted(message: TUniversalMessage): Record<string, unknown> {
  const { id: _id, timestamp: _timestamp, ...rest } = message as unknown as Record<string, unknown>;
  return rest;
}

describe('Gemma Chat Completions characterization', () => {
  it('sends the same body for one response, an assembled stream and a frame stream', async () => {
    const completed = setup(() => RESPONSE);
    await completed.provider.chat(MESSAGES, OPTIONS);

    const assembled = setup(() => streamOf(CHUNKS));
    await assembled.provider.chat(MESSAGES, { ...OPTIONS, onTextDelta: () => undefined });

    const framed = setup(() => streamOf(CHUNKS));
    for await (const _frame of framed.provider.chatStream(MESSAGES, OPTIONS)) {
      // drain
    }

    expect({
      completed: completed.create.mock.calls[0]![0],
      assembled: assembled.create.mock.calls[0]![0],
      framed: framed.create.mock.calls[0]![0],
    }).toMatchInlineSnapshot(`
      {
        "assembled": {
          "max_tokens": 64,
          "messages": [
            {
              "content": "Be brief.",
              "role": "system",
            },
            {
              "content": "hello",
              "role": "user",
            },
          ],
          "model": "gemma-test",
          "stream": true,
          "temperature": 0.2,
          "tool_choice": "auto",
          "tools": [
            {
              "function": {
                "description": "Declared test tool",
                "name": "DeclaredTool",
                "parameters": {
                  "properties": {
                    "background": {
                      "type": "boolean",
                    },
                    "prompt": {
                      "type": "string",
                    },
                  },
                  "required": [
                    "prompt",
                  ],
                  "type": "object",
                },
              },
              "type": "function",
            },
          ],
        },
        "completed": {
          "max_tokens": 64,
          "messages": [
            {
              "content": "Be brief.",
              "role": "system",
            },
            {
              "content": "hello",
              "role": "user",
            },
          ],
          "model": "gemma-test",
          "temperature": 0.2,
          "tool_choice": "auto",
          "tools": [
            {
              "function": {
                "description": "Declared test tool",
                "name": "DeclaredTool",
                "parameters": {
                  "properties": {
                    "background": {
                      "type": "boolean",
                    },
                    "prompt": {
                      "type": "string",
                    },
                  },
                  "required": [
                    "prompt",
                  ],
                  "type": "object",
                },
              },
              "type": "function",
            },
          ],
        },
        "framed": {
          "max_tokens": 64,
          "messages": [
            {
              "content": "Be brief.",
              "role": "system",
            },
            {
              "content": "hello",
              "role": "user",
            },
          ],
          "model": "gemma-test",
          "stream": true,
          "temperature": 0.2,
          "tool_choice": "auto",
          "tools": [
            {
              "function": {
                "description": "Declared test tool",
                "name": "DeclaredTool",
                "parameters": {
                  "properties": {
                    "background": {
                      "type": "boolean",
                    },
                    "prompt": {
                      "type": "string",
                    },
                  },
                  "required": [
                    "prompt",
                  ],
                  "type": "object",
                },
              },
              "type": "function",
            },
          ],
        },
      }
    `);
  });

  it('projects a response with reasoning text and a pseudo tool call', async () => {
    const { provider } = setup(() => RESPONSE);
    const reply = await provider.chat(MESSAGES, OPTIONS);
    const { metadata, ...rest } = redacted(reply) as { metadata?: Record<string, unknown> };
    // The answering model is a wire fact the completed reply did not name before.
    const { model: _model, ...projectedMetadata } = metadata ?? {};
    expect({ ...rest, metadata: projectedMetadata }).toMatchInlineSnapshot(`
      {
        "content": "Visible answer",
        "metadata": {
          "finishReason": "stop",
          "gemmaRawContent": "<|channel>thought
      hidden<channel|>Visible <|tool_call>call:DeclaredTool{prompt:<|"|>go<|"|>,background:true}<tool_call|>answer",
          "gemmaReasoningFiltered": true,
          "rawToolCallText": "<|tool_call>call:DeclaredTool{prompt:<|"|>go<|"|>,background:true}<tool_call|>",
          "toolCallTextProjected": true,
          "usageProvenance": "complete",
        },
        "role": "assistant",
        "state": "complete",
        "toolCalls": [
          {
            "function": {
              "arguments": "{"prompt":"go","background":true}",
              "name": "DeclaredTool",
            },
            "id": "gemma_call_0",
            "type": "function",
          },
        ],
        "usage": {
          "completionTokens": 5,
          "promptTokens": 3,
          "totalTokens": 8,
        },
      }
    `);
  });

  it('projects an assembled stream with reasoning text and a pseudo tool call', async () => {
    const { provider } = setup(() => streamOf(CHUNKS));
    const thinking: string[] = [];
    const visible: string[] = [];
    const reply = await provider.chat(MESSAGES, {
      ...OPTIONS,
      onTextDelta: (text) => visible.push(text),
      onThinkingDelta: (text) => thinking.push(text),
    });
    expect({ reply: redacted(reply), visible, thinking }).toMatchInlineSnapshot(`
      {
        "reply": {
          "content": "Visible answer",
          "metadata": {
            "finishReason": "stop",
            "gemmaRawContent": "<|channel>thought
      hidden<channel|>Visible answer",
            "gemmaReasoningFiltered": true,
            "model": "gemma-test",
            "rawToolCallText": "<|tool_call>call:DeclaredTool{prompt:<|"|>go<|"|>,background:true}<tool_call|>",
            "toolCallTextProjected": true,
          },
          "role": "assistant",
          "state": "complete",
          "toolCalls": [
            {
              "function": {
                "arguments": "{"prompt":"go","background":true}",
                "name": "DeclaredTool",
              },
              "id": "gemma_call_0",
              "type": "function",
            },
          ],
        },
        "thinking": [
          "hidden",
        ],
        "visible": [
          "Visible answer",
        ],
      }
    `);
  });

  it('projects a frame stream with reasoning text and a pseudo tool call', async () => {
    const { provider } = setup(() => streamOf(CHUNKS));
    const frames: Record<string, unknown>[] = [];
    for await (const frame of provider.chatStream(MESSAGES, OPTIONS)) frames.push(redacted(frame));
    expect(frames).toMatchInlineSnapshot(`
      [
        {
          "content": "",
          "metadata": {
            "isComplete": false,
            "isStreamChunk": true,
          },
          "role": "assistant",
          "state": "complete",
          "toolCalls": [
            {
              "function": {
                "arguments": "{"prompt":"go","background":true}",
                "name": "DeclaredTool",
              },
              "id": "gemma_call_0",
              "type": "function",
            },
          ],
        },
        {
          "content": "Visible answer",
          "metadata": {
            "isComplete": false,
            "isStreamChunk": true,
          },
          "role": "assistant",
          "state": "complete",
        },
      ]
    `);
  });
});
