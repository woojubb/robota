import { describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../provider';

import type { IOpenAIProviderOptions } from '../types';
import type { IChatOptions, IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';

/**
 * Records the exact Chat Completions body an `OpenAIProvider` sends, so a change to how that body
 * is assembled shows up here as a wire change.
 */

const TOOL: IToolSchema = {
  name: 'classify_invoice',
  description: 'Classify an invoice.',
  parameters: {
    type: 'object',
    properties: { category: { type: 'string' } },
    required: ['category'],
  },
};

const SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' } },
  required: ['title'],
};

const MESSAGES: TUniversalMessage[] = [
  { id: 'm1', state: 'complete', role: 'system', content: 'be brief', timestamp: new Date(0) },
  { id: 'm2', state: 'complete', role: 'user', content: 'hello', timestamp: new Date(0) },
] as unknown as TUniversalMessage[];

const EXPECTED_MESSAGES = [
  { role: 'system', content: 'be brief' },
  { role: 'user', content: 'hello' },
];

async function sentBody(
  providerOptions: Partial<IOpenAIProviderOptions>,
  chatOptions: IChatOptions,
): Promise<Record<string, unknown>> {
  const create = vi.fn().mockResolvedValue({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'gpt-4o',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  });
  const client = { chat: { completions: { create } }, baseURL: 'https://example.invalid/v1' };
  const provider = new OpenAIProvider({
    client: client as never,
    apiSurface: 'chat-completions',
    ...providerOptions,
  });
  await provider.chat(MESSAGES, chatOptions);
  return create.mock.calls[0]![0] as Record<string, unknown>;
}

describe('the Chat Completions request body of OpenAIProvider', () => {
  it('sends only the model and messages for a bare call', async () => {
    expect(await sentBody({}, { model: 'gpt-4o' })).toEqual({
      model: 'gpt-4o',
      messages: EXPECTED_MESSAGES,
    });
  });

  it('uses the provider default model and carries temperature and maxTokens', async () => {
    expect(
      await sentBody({ defaultModel: 'gpt-default' }, { temperature: 0.5, maxTokens: 32 }),
    ).toEqual({
      model: 'gpt-default',
      messages: EXPECTED_MESSAGES,
      temperature: 0.5,
      max_tokens: 32,
    });
  });

  it('sends tools with the default tool choice and no strict flag', async () => {
    expect(await sentBody({}, { model: 'gpt-4o', tools: [TOOL] })).toEqual({
      model: 'gpt-4o',
      messages: EXPECTED_MESSAGES,
      tools: [
        {
          type: 'function',
          function: {
            name: 'classify_invoice',
            description: 'Classify an invoice.',
            parameters: TOOL.parameters,
          },
        },
      ],
      tool_choice: 'auto',
    });
  });

  it('sends a forced tool choice', async () => {
    const body = await sentBody(
      {},
      { model: 'gpt-4o', tools: [TOOL], toolChoice: { tool: 'classify_invoice' } },
    );
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'classify_invoice' } });
  });

  it('declares each function strict and closes its schema with strictTools', async () => {
    const body = await sentBody({ strictTools: true }, { model: 'gpt-4o', tools: [TOOL] });
    expect(body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'classify_invoice',
          description: 'Classify an invoice.',
          parameters: {
            type: 'object',
            properties: { category: { type: 'string' } },
            required: ['category'],
            additionalProperties: false,
          },
          strict: true,
        },
      },
    ]);
  });

  it('sends the parallel tool policy only together with tools', async () => {
    const withTools = await sentBody(
      { parallelToolCalls: false },
      { model: 'gpt-4o', tools: [TOOL] },
    );
    expect(withTools.parallel_tool_calls).toBe(false);

    const withoutTools = await sentBody({ parallelToolCalls: false }, { model: 'gpt-4o' });
    expect(withoutTools).toEqual({ model: 'gpt-4o', messages: EXPECTED_MESSAGES });
  });

  it('spreads extra body fields below every field the provider writes', async () => {
    const body = await sentBody(
      { extraBody: { provider: { order: ['a'] }, seed: 7 } },
      { model: 'gpt-4o', temperature: 0.2, tools: [TOOL] },
    );
    expect(body).toEqual({
      provider: { order: ['a'] },
      seed: 7,
      model: 'gpt-4o',
      messages: EXPECTED_MESSAGES,
      temperature: 0.2,
      tools: expect.any(Array),
      tool_choice: 'auto',
    });
  });

  it('sends a per-call json_schema format as a named schema', async () => {
    const body = await sentBody(
      {},
      { model: 'gpt-4o', responseFormat: { type: 'json_schema', name: 'report', schema: SCHEMA } },
    );
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'report', schema: SCHEMA },
    });
  });

  it('names a per-call json_schema format structured_output when it has no name', async () => {
    const body = await sentBody(
      {},
      { model: 'gpt-4o', responseFormat: { type: 'json_schema', schema: SCHEMA } },
    );
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'structured_output', schema: SCHEMA },
    });
  });

  it('sends a per-call json_object format', async () => {
    const body = await sentBody({}, { model: 'gpt-4o', responseFormat: { type: 'json_object' } });
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('sends nothing for a per-call text format', async () => {
    const body = await sentBody({}, { model: 'gpt-4o', responseFormat: { type: 'text' } });
    expect(body).toEqual({ model: 'gpt-4o', messages: EXPECTED_MESSAGES });
  });

  it('sends the provider-level json_schema format with its description and strict flag', async () => {
    const body = await sentBody(
      {
        responseFormat: 'json_schema',
        jsonSchema: { name: 'report', schema: SCHEMA, description: 'A report', strict: true },
      },
      { model: 'gpt-4o' },
    );
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'report', schema: SCHEMA, description: 'A report', strict: true },
    });
  });

  it('sends the provider-level json_object format and nothing for provider-level text', async () => {
    const jsonObject = await sentBody({ responseFormat: 'json_object' }, { model: 'gpt-4o' });
    expect(jsonObject.response_format).toEqual({ type: 'json_object' });

    const text = await sentBody({ responseFormat: 'text' }, { model: 'gpt-4o' });
    expect(text).toEqual({ model: 'gpt-4o', messages: EXPECTED_MESSAGES });
  });

  it('lets a per-call format replace the provider-level one', async () => {
    const body = await sentBody(
      { responseFormat: 'json_object' },
      { model: 'gpt-4o', responseFormat: { type: 'json_schema', name: 'report', schema: SCHEMA } },
    );
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'report', schema: SCHEMA },
    });
  });

  it('sends a per-call text format over a provider-level format as nothing', async () => {
    const body = await sentBody(
      { responseFormat: 'json_object' },
      { model: 'gpt-4o', responseFormat: { type: 'text' } },
    );
    expect(body).toEqual({ model: 'gpt-4o', messages: EXPECTED_MESSAGES });
  });

  it('combines every request option in one body', async () => {
    const body = await sentBody(
      {
        strictTools: true,
        parallelToolCalls: true,
        extraBody: { seed: 1 },
        responseFormat: 'json_object',
      },
      { model: 'gpt-4o', temperature: 0, maxTokens: 8, tools: [TOOL], toolChoice: 'required' },
    );
    expect(Object.keys(body).sort()).toEqual([
      'max_tokens',
      'messages',
      'model',
      'parallel_tool_calls',
      'response_format',
      'seed',
      'temperature',
      'tool_choice',
      'tools',
    ]);
    expect(body.tool_choice).toBe('required');
    expect(body.parallel_tool_calls).toBe(true);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });
});
