import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TUniversalMessage } from '@robota-sdk/agent-core';

const generateContentMock = vi.fn();
const generateContentStreamMock = vi.fn();
const genAiConstructorMock = vi.fn();

vi.mock('@google/genai', () => {
  class GoogleGenAI {
    public readonly models = {
      generateContent: generateContentMock,
      generateContentStream: generateContentStreamMock,
    };

    // The base URL the real SDK client reports, which the verified-endpoint test reads.
    public readonly apiClient = { getBaseUrl: () => 'https://generativelanguage.googleapis.com/' };

    public constructor(options: { apiKey: string }) {
      genAiConstructorMock(options);
    }
  }

  return {
    GoogleGenAI,
    Type: {
      STRING: 'STRING',
      NUMBER: 'NUMBER',
      INTEGER: 'INTEGER',
      BOOLEAN: 'BOOLEAN',
      ARRAY: 'ARRAY',
      OBJECT: 'OBJECT',
    },
  };
});

function createUserMessage(content: string): TUniversalMessage {
  return {
    id: 'msg-1',
    state: 'complete' as const,
    role: 'user',
    content,
    timestamp: new Date(),
  };
}

function createSystemMessage(content: string): TUniversalMessage {
  return {
    id: 'sys-1',
    state: 'complete' as const,
    role: 'system',
    content,
    timestamp: new Date(),
  };
}

describe('GeminiProvider @google/genai transport', () => {
  beforeEach(() => {
    vi.resetModules();
    generateContentMock.mockReset();
    generateContentStreamMock.mockReset();
    genAiConstructorMock.mockClear();
  });

  it('uses GoogleGenAI models.generateContent with config payload shape', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] } }],
    });
    const { GeminiProvider } = await import('./provider');

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    const response = await provider.chat([createUserMessage('hello')], {
      model: 'gemini-3-flash-preview',
      temperature: 0.4,
      maxTokens: 128,
      tools: [
        {
          name: 'search',
          description: 'Search the web',
          parameters: { type: 'object', properties: { q: { type: 'string' } } },
        },
      ],
    });

    expect(response.content).toBe('done');
    expect(genAiConstructorMock).toHaveBeenCalledWith({ apiKey: 'test-key' });
    expect(generateContentMock).toHaveBeenCalledWith({
      model: 'gemini-3-flash-preview',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      config: {
        temperature: 0.4,
        maxOutputTokens: 128,
        responseModalities: ['TEXT'],
        tools: [
          {
            functionDeclarations: [
              {
                name: 'search',
                description: 'Search the web',
                parameters: { type: 'OBJECT', properties: { q: { type: 'STRING' } } },
              },
            ],
          },
        ],
      },
    });
  });

  it('resolves verified effort into thinkingLevel while preserving non-control config', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] } }],
    });
    const { GeminiProvider } = await import('./provider');
    const outcomes: unknown[] = [];

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      thinkingConfig: { includeThoughts: true },
    });
    await provider.chat([createUserMessage('hello')], {
      model: 'gemini-3-flash-preview',
      effort: 'max',
      onModelEffortOutcome: (outcome) => outcomes.push(outcome),
    });

    expect(generateContentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' },
        }),
      }),
    );
    expect(outcomes).toEqual([
      expect.objectContaining({
        resolution: expect.objectContaining({ effective: 'high', disposition: 'clamped' }),
        nativeControl: { state: 'sent', id: 'thinkingConfig.thinkingLevel' },
        providerDispatch: { state: 'sent' },
      }),
    ]);
  });

  it('rejects a conflicting static thinking control', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] } }],
    });
    const { GeminiProvider } = await import('./provider');
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      thinkingConfig: { thinkingLevel: 'LOW' },
    });

    await expect(
      provider.chat([createUserMessage('hello')], {
        model: 'gemini-3-flash-preview',
        effort: 'high',
      }),
    ).rejects.toThrow('conflicts with static thinkingConfig.thinkingLevel');
  });

  it('unknown models omit the native control and expose not-applied', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] } }],
    });
    const { GeminiProvider } = await import('./provider');
    const outcomes: unknown[] = [];
    const provider = new GeminiProvider({ apiKey: 'test-key' });

    await provider.chat([createUserMessage('hello')], {
      model: 'unknown-gemini-model',
      effort: 'high',
      onModelEffortOutcome: (outcome) => outcomes.push(outcome),
    });

    const request = generateContentMock.mock.calls[0]?.[0] as {
      config: Record<string, unknown>;
    };
    expect(request.config['thinkingConfig']).toBeUndefined();
    expect(outcomes).toEqual([
      expect.objectContaining({
        resolution: expect.objectContaining({ effective: null, disposition: 'not-applied' }),
        nativeControl: { state: 'omitted', reason: 'model-effort-not-applied' },
        providerDispatch: { state: 'sent' },
      }),
    ]);
  });

  it('maps json_schema responseFormat onto responseSchema + JSON mime type', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: '{"title": "ok"}' }] } }],
    });
    const { GeminiProvider } = await import('./provider');

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    const schema = {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    };
    await provider.chat([createUserMessage('report please')], {
      model: 'gemini-3-flash-preview',
      responseFormat: { type: 'json_schema', name: 'report', schema },
    });

    expect(generateContentMock).toHaveBeenCalledWith({
      model: 'gemini-3-flash-preview',
      contents: [{ role: 'user', parts: [{ text: 'report please' }] }],
      config: {
        responseModalities: ['TEXT'],
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
    });
  });

  it('uses provider defaultModel when chat options omit model', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] } }],
    });
    const { GeminiProvider } = await import('./provider');

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      defaultModel: 'gemini-3-flash-preview',
    });
    await provider.chat([createUserMessage('hello')]);

    expect(generateContentMock).toHaveBeenCalledWith({
      model: 'gemini-3-flash-preview',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      config: {
        responseModalities: ['TEXT'],
      },
    });
  });

  it('sends system messages through config.systemInstruction', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] } }],
    });
    const { GeminiProvider } = await import('./provider');

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    await provider.chat([createSystemMessage('You are concise.'), createUserMessage('hello')], {
      model: 'gemini-3-flash-preview',
    });

    expect(generateContentMock).toHaveBeenCalledWith({
      model: 'gemini-3-flash-preview',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      config: {
        responseModalities: ['TEXT'],
        systemInstruction: 'You are concise.',
      },
    });
  });

  it('passes structured output, thinking, and safety config to Gemini', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: '{"answer":"done"}' }] } }],
    });
    const { GeminiProvider } = await import('./provider');

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      responseJsonSchema: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
      },
      thinkingConfig: { thinkingLevel: 'LOW' },
      safetySettings: [{ category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' }],
    });
    await provider.chat([createUserMessage('hello')], { model: 'gemini-3-flash-preview' });

    expect(generateContentMock).toHaveBeenCalledWith({
      model: 'gemini-3-flash-preview',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      config: {
        responseModalities: ['TEXT'],
        responseMimeType: 'application/json',
        responseJsonSchema: {
          type: 'object',
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
        thinkingConfig: { thinkingLevel: 'LOW' },
        safetySettings: [{ category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' }],
      },
    });
  });

  it('uses GoogleGenAI models.generateContentStream as an async iterable', async () => {
    generateContentStreamMock.mockResolvedValue(
      (async function* () {
        yield { text: 'Hello' };
        yield { text: ' world' };
      })(),
    );
    const { GeminiProvider } = await import('./provider');

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    const chunks: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream([createUserMessage('hello')], {
      model: 'gemini-3-flash-preview',
    })) {
      chunks.push(chunk);
    }

    expect(chunks.map((chunk) => chunk.content)).toEqual(['Hello', ' world']);
    expect(generateContentStreamMock).toHaveBeenCalledWith({
      model: 'gemini-3-flash-preview',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      config: {
        responseModalities: ['TEXT'],
      },
    });
  });

  // agent-core SPEC, Cancellation Contract: the run's signal reaches every provider request.
  it.each([
    ['chat() without a delta callback', 'generateContent', false],
    ['chat() with a delta callback', 'generateContentStream', true],
    ['chatStream()', 'generateContentStream', false],
  ] as const)(
    "%s hands the run's own signal to %s as config.abortSignal",
    async (callSite, method, withDelta) => {
      generateContentMock.mockResolvedValue({
        candidates: [{ content: { parts: [{ text: 'done' }] } }],
      });
      generateContentStreamMock.mockImplementation(async () =>
        (async function* () {
          yield { text: 'done' };
        })(),
      );
      const { GeminiProvider } = await import('./provider');
      const provider = new GeminiProvider({ apiKey: 'test-key' });
      const controller = new AbortController();
      const options = {
        model: 'gemini-3-flash-preview',
        signal: controller.signal,
        ...(withDelta && { onTextDelta: () => undefined }),
      };

      if (callSite === 'chatStream()') {
        for await (const _chunk of provider.chatStream([createUserMessage('hello')], options)) {
          // drain
        }
      } else {
        await provider.chat([createUserMessage('hello')], options);
      }

      const mock = method === 'generateContent' ? generateContentMock : generateContentStreamMock;
      expect(mock).toHaveBeenCalledTimes(1);
      const request = mock.mock.calls[0]?.[0] as { config?: { abortSignal?: AbortSignal } };
      expect(request.config?.abortSignal).toBe(controller.signal);
    },
  );
});
