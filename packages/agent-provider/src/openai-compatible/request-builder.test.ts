import { describe, expect, it } from 'vitest';

import { buildOpenAICompatibleRequestParams } from './request-builder';

import type { IChatOptions, IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';

const MESSAGES: TUniversalMessage[] = [
  { role: 'user', content: 'hello', timestamp: new Date(0) },
] as unknown as TUniversalMessage[];

const TOOLS: IToolSchema[] = [
  {
    name: 'read_file',
    description: 'Read a file',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
];

describe('buildOpenAICompatibleRequestParams', () => {
  it('prefers the per-call model over the provider default', () => {
    const params = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { model: 'per-call' } as IChatOptions,
      defaultModel: 'provider-default',
    });

    expect(params.model).toBe('per-call');
  });

  it('falls back to the provider default when the call names no model', () => {
    const params = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: undefined,
      defaultModel: 'provider-default',
    });

    expect(params.model).toBe('provider-default');
  });

  it('throws when neither the call nor the provider names a model', () => {
    expect(() =>
      buildOpenAICompatibleRequestParams({
        messages: MESSAGES,
        options: undefined,
        defaultModel: undefined,
      }),
    ).toThrow(/Model is required in chat options/);
  });

  it('omits optional fields the caller did not set, rather than sending them as undefined', () => {
    const params = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: undefined,
      defaultModel: 'm',
    });

    expect(Object.keys(params).sort()).toEqual(['messages', 'model']);
  });

  it('passes temperature and maxTokens through under their wire names', () => {
    const params = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { temperature: 0.25, maxTokens: 64 } as IChatOptions,
      defaultModel: 'm',
    });

    expect(params.temperature).toBe(0.25);
    expect(params.max_tokens).toBe(64);
  });

  it('sends tools together with a tool_choice, and neither without the other', () => {
    const withTools = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { tools: TOOLS, toolChoice: { tool: 'read_file' } } as IChatOptions,
      defaultModel: 'm',
    });

    expect(withTools.tools).toHaveLength(1);
    expect(withTools.tool_choice).toEqual({ type: 'function', function: { name: 'read_file' } });

    const withoutTools = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { toolChoice: 'required' } as IChatOptions,
      defaultModel: 'm',
    });

    expect(withoutTools.tools).toBeUndefined();
    expect(withoutTools.tool_choice).toBeUndefined();
  });

  it('defaults tool_choice to the wire default when tools are sent without a directive', () => {
    const params = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { tools: TOOLS } as IChatOptions,
      defaultModel: 'm',
    });

    expect(params.tool_choice).toBe('auto');
  });
});

describe('buildOpenAICompatibleRequestParams — response_format', () => {
  // The builder is the ONE place that decides what a compat request carries. Emission is gated on
  // the DECLARED capability: a model that declares `json_schema` takes either format, a model that
  // declares only `json_object` (deepseek) takes JSON mode, and a model that declares neither
  // (qwen, gemma) gets nothing, because the documented deployment targets include servers that
  // reject unknown parameters.
  const DECLARING = {
    vendorDefault: ['tools', 'json_schema', 'streaming'],
    verifiedAt: '2026-01-01',
    sourceUrl: 'https://example.invalid/models',
  } as const;
  const JSON_OBJECT_ONLY = {
    vendorDefault: ['tools', 'json_object', 'streaming'],
    verifiedAt: '2026-01-01',
    sourceUrl: 'https://example.invalid/models',
  } as const;
  const SILENT = {
    vendorDefault: ['tools', 'streaming'],
    verifiedAt: '2026-01-01',
    sourceUrl: 'https://example.invalid/models',
  } as const;
  const UNFILLED = {
    vendorDefault: [],
    verifiedAt: '2026-01-01',
    sourceUrl: 'https://example.invalid/models',
  } as const;

  const SCHEMA_OPTIONS = {
    model: 'test-model',
    responseFormat: { type: 'json_schema', schema: { type: 'object' }, name: 'Answer' },
  } as unknown as IChatOptions;
  const JSON_OBJECT_OPTIONS = {
    model: 'test-model',
    responseFormat: { type: 'json_object' },
  } as unknown as IChatOptions;
  const TEXT_OPTIONS = {
    model: 'test-model',
    responseFormat: { type: 'text' },
  } as unknown as IChatOptions;

  const build = (options: IChatOptions | undefined, table?: unknown) =>
    buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options,
      defaultModel: 'test-model',
      ...(table === undefined ? {} : { capabilityTable: table as never }),
    }) as unknown as Record<string, unknown>;

  it('emits response_format for a model that declares json_schema', () => {
    expect(build(SCHEMA_OPTIONS, DECLARING).response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'Answer', schema: { type: 'object' } },
    });
  });

  it('emits nothing for a model whose table omits json_schema', () => {
    expect(build(SCHEMA_OPTIONS, SILENT)).not.toHaveProperty('response_format');
  });

  it('emits nothing when the provider publishes no capability table at all', () => {
    // Silence is not permission — this is the branch gemma takes, and it must stay today's behaviour.
    expect(build(SCHEMA_OPTIONS)).not.toHaveProperty('response_format');
  });

  it('emits nothing when the caller asked for no response format', () => {
    const options = { model: 'test-model' } as unknown as IChatOptions;
    expect(build(options, DECLARING)).not.toHaveProperty('response_format');
  });

  it('carries a non-schema format type through unchanged', () => {
    expect(build(JSON_OBJECT_OPTIONS, DECLARING).response_format).toEqual({ type: 'json_object' });
    expect(build(TEXT_OPTIONS, DECLARING).response_format).toEqual({ type: 'text' });
  });

  describe('a model that declares only json_object', () => {
    it('sends JSON mode on the wire', () => {
      expect(build(JSON_OBJECT_OPTIONS, JSON_OBJECT_ONLY).response_format).toEqual({
        type: 'json_object',
      });
    });

    it('sends no schema request, because it takes no schema parameter', () => {
      expect(build(SCHEMA_OPTIONS, JSON_OBJECT_ONLY)).not.toHaveProperty('response_format');
    });

    it('sends no text format, which json_object does not cover', () => {
      expect(build(TEXT_OPTIONS, JSON_OBJECT_ONLY)).not.toHaveProperty('response_format');
    });

    it('sends JSON mode for the model that declares it and nothing for one that does not', () => {
      const perModel = {
        ...SILENT,
        deviations: {
          'json-model': {
            capabilities: ['json_object'],
            verifiedAt: '2026-01-01',
            sourceUrl: 'https://example.invalid/models',
          },
        },
      } as const;
      const jsonOptions = { ...JSON_OBJECT_OPTIONS, model: 'json-model' } as IChatOptions;
      expect(build(jsonOptions, perModel).response_format).toEqual({ type: 'json_object' });
      expect(build(JSON_OBJECT_OPTIONS, perModel)).not.toHaveProperty('response_format');
    });
  });

  describe('JSON mode for a model that declares nothing', () => {
    it('sends nothing when the table lists capabilities without json_object or json_schema', () => {
      expect(build(JSON_OBJECT_OPTIONS, SILENT)).not.toHaveProperty('response_format');
    });

    it('sends nothing when the table is unfilled, because silence is not permission', () => {
      expect(build(JSON_OBJECT_OPTIONS, UNFILLED)).not.toHaveProperty('response_format');
    });

    it('sends nothing when the provider publishes no capability table at all', () => {
      expect(build(JSON_OBJECT_OPTIONS)).not.toHaveProperty('response_format');
    });
  });

  describe('structured output as asked', () => {
    it('sends the field the caller asked for without a declaration', () => {
      const params = buildOpenAICompatibleRequestParams({
        messages: MESSAGES,
        options: JSON_OBJECT_OPTIONS,
        defaultModel: 'm',
        structuredOutput: 'as-asked',
      });
      expect(params.response_format).toEqual({ type: 'json_object' });
    });

    it('sends a schema with no capability table', () => {
      const params = buildOpenAICompatibleRequestParams({
        messages: MESSAGES,
        options: SCHEMA_OPTIONS,
        defaultModel: 'm',
        structuredOutput: 'as-asked',
      });
      expect(params.response_format).toEqual({
        type: 'json_schema',
        json_schema: { name: 'Answer', schema: { type: 'object' } },
      });
    });

    it('emits nothing for text, even for a model that declares json_schema', () => {
      const params = buildOpenAICompatibleRequestParams({
        messages: MESSAGES,
        options: TEXT_OPTIONS,
        defaultModel: 'm',
        capabilityTable: DECLARING as never,
        structuredOutput: 'as-asked',
      });
      expect(params).not.toHaveProperty('response_format');
    });

    it('still gates declared-only on the table', () => {
      const params = buildOpenAICompatibleRequestParams({
        messages: MESSAGES,
        options: SCHEMA_OPTIONS,
        defaultModel: 'm',
        capabilityTable: SILENT as never,
        structuredOutput: 'declared-only',
      });
      expect(params).not.toHaveProperty('response_format');
    });
  });
});

describe('buildOpenAICompatibleRequestParams — request options', () => {
  const FULL_OPTIONS = {
    temperature: 0.5,
    maxTokens: 16,
    tools: TOOLS,
    toolChoice: 'required',
  } as unknown as IChatOptions;

  it('writes the extra body below every field the builder writes', () => {
    const params = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: FULL_OPTIONS,
      defaultModel: 'm',
      parallelToolCalls: true,
      extraBody: {
        model: 'other',
        messages: [],
        temperature: 9,
        max_tokens: 9,
        tools: [],
        tool_choice: 'none',
        parallel_tool_calls: false,
        seed: 1,
      },
    }) as unknown as Record<string, unknown>;

    expect(params.model).toBe('m');
    expect(params.messages).toHaveLength(1);
    expect(params.temperature).toBe(0.5);
    expect(params.max_tokens).toBe(16);
    expect(params.tools).toHaveLength(1);
    expect(params.tool_choice).toBe('required');
    expect(params.parallel_tool_calls).toBe(true);
    expect(params.seed).toBe(1);
  });

  it('sends the parallel policy only with tools', () => {
    const withTools = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { tools: TOOLS } as IChatOptions,
      defaultModel: 'm',
      parallelToolCalls: false,
    }) as unknown as Record<string, unknown>;
    const withoutTools = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: undefined,
      defaultModel: 'm',
      parallelToolCalls: false,
    });

    expect(withTools.parallel_tool_calls).toBe(false);
    expect(withoutTools).not.toHaveProperty('parallel_tool_calls');
  });

  it('declares each function strict only when asked', () => {
    const strict = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { tools: TOOLS } as IChatOptions,
      defaultModel: 'm',
      strictTools: true,
    });
    const plain = buildOpenAICompatibleRequestParams({
      messages: MESSAGES,
      options: { tools: TOOLS } as IChatOptions,
      defaultModel: 'm',
    });

    expect(strict.tools?.[0]).toMatchObject({ function: { strict: true } });
    expect(plain.tools?.[0]).not.toMatchObject({ function: { strict: true } });
  });
});
