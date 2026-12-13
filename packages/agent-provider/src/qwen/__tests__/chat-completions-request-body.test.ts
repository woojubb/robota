/**
 * The exact Chat Completions body a Qwen call sends, for fixed input: completed, streamed, and
 * completed-with-text-callback (assembled from a stream). A change to any of them is a change to
 * what Qwen's endpoint receives.
 */
import {
  createAssistantMessage,
  createSystemMessage,
  createToolMessage,
  createUserMessage,
} from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { QwenProvider } from '../provider';

import type { IChatOptions, IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'qwen-plus',
  choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
};

const chunks = [
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'qwen-plus',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }],
  },
  {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'qwen-plus',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  },
];

async function* chunkStream(): AsyncIterable<unknown> {
  for (const chunk of chunks) yield chunk;
}

const tool: IToolSchema = {
  name: 'inspect_file',
  description: 'Inspect a file',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
};

const messages: TUniversalMessage[] = [
  createSystemMessage('You are terse.'),
  createUserMessage('Look at a.txt'),
  createAssistantMessage('', {
    toolCalls: [
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'inspect_file', arguments: '{"path":"a.txt"}' },
      },
    ],
  }),
  createToolMessage('contents', { toolCallId: 'call_1', name: 'inspect_file' }),
  createUserMessage('Summarize it'),
];

const options: IChatOptions = {
  model: 'qwen-plus',
  temperature: 0.3,
  maxTokens: 256,
  tools: [tool],
  toolChoice: 'auto',
};

function providerWith(create: ReturnType<typeof vi.fn>): QwenProvider {
  return new QwenProvider({
    client: {
      chat: { completions: { create } },
      responses: { create: vi.fn() },
    } as unknown as OpenAI,
  });
}

describe('the Chat Completions body Qwen sends', () => {
  it('for a completed reply', async () => {
    const create = vi.fn().mockResolvedValue(completion);
    await providerWith(create).chat(messages, options);
    expect(create.mock.calls[0]?.[0]).toMatchInlineSnapshot(`
      {
        "max_tokens": 256,
        "messages": [
          {
            "content": "You are terse.",
            "role": "system",
          },
          {
            "content": "Look at a.txt",
            "role": "user",
          },
          {
            "content": null,
            "role": "assistant",
            "tool_calls": [
              {
                "function": {
                  "arguments": "{"path":"a.txt"}",
                  "name": "inspect_file",
                },
                "id": "call_1",
                "type": "function",
              },
            ],
          },
          {
            "content": "contents",
            "role": "tool",
            "tool_call_id": "call_1",
          },
          {
            "content": "Summarize it",
            "role": "user",
          },
        ],
        "model": "qwen-plus",
        "temperature": 0.3,
        "tool_choice": "auto",
        "tools": [
          {
            "function": {
              "description": "Inspect a file",
              "name": "inspect_file",
              "parameters": {
                "properties": {
                  "path": {
                    "type": "string",
                  },
                },
                "required": [
                  "path",
                ],
                "type": "object",
              },
            },
            "type": "function",
          },
        ],
      }
    `);
  });

  it('for a streamed reply', async () => {
    const create = vi.fn().mockResolvedValue(chunkStream());
    for await (const chunk of providerWith(create).chatStream(messages, options)) void chunk;
    expect(create.mock.calls[0]?.[0]).toMatchInlineSnapshot(`
      {
        "max_tokens": 256,
        "messages": [
          {
            "content": "You are terse.",
            "role": "system",
          },
          {
            "content": "Look at a.txt",
            "role": "user",
          },
          {
            "content": null,
            "role": "assistant",
            "tool_calls": [
              {
                "function": {
                  "arguments": "{"path":"a.txt"}",
                  "name": "inspect_file",
                },
                "id": "call_1",
                "type": "function",
              },
            ],
          },
          {
            "content": "contents",
            "role": "tool",
            "tool_call_id": "call_1",
          },
          {
            "content": "Summarize it",
            "role": "user",
          },
        ],
        "model": "qwen-plus",
        "stream": true,
        "temperature": 0.3,
        "tool_choice": "auto",
        "tools": [
          {
            "function": {
              "description": "Inspect a file",
              "name": "inspect_file",
              "parameters": {
                "properties": {
                  "path": {
                    "type": "string",
                  },
                },
                "required": [
                  "path",
                ],
                "type": "object",
              },
            },
            "type": "function",
          },
        ],
      }
    `);
  });

  it('for a completed reply assembled from a stream because a text callback is set', async () => {
    const create = vi.fn().mockResolvedValue(chunkStream());
    await providerWith(create).chat(messages, { ...options, onTextDelta: () => undefined });
    expect(create.mock.calls[0]?.[0]).toMatchInlineSnapshot(`
      {
        "max_tokens": 256,
        "messages": [
          {
            "content": "You are terse.",
            "role": "system",
          },
          {
            "content": "Look at a.txt",
            "role": "user",
          },
          {
            "content": null,
            "role": "assistant",
            "tool_calls": [
              {
                "function": {
                  "arguments": "{"path":"a.txt"}",
                  "name": "inspect_file",
                },
                "id": "call_1",
                "type": "function",
              },
            ],
          },
          {
            "content": "contents",
            "role": "tool",
            "tool_call_id": "call_1",
          },
          {
            "content": "Summarize it",
            "role": "user",
          },
        ],
        "model": "qwen-plus",
        "stream": true,
        "temperature": 0.3,
        "tool_choice": "auto",
        "tools": [
          {
            "function": {
              "description": "Inspect a file",
              "name": "inspect_file",
              "parameters": {
                "properties": {
                  "path": {
                    "type": "string",
                  },
                },
                "required": [
                  "path",
                ],
                "type": "object",
              },
            },
            "type": "function",
          },
        ],
      }
    `);
  });
});
