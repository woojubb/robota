import { describe, expect, it, vi, beforeEach } from 'vitest';

import { GeminiProvider } from './provider';

import type { IProviderCallStatement, TUniversalMessage } from '@robota-sdk/agent-core';

const generateContentMock = vi.fn();
const generateContentStreamMock = vi.fn();

vi.mock('@google/genai', () => {
  class GoogleGenAI {
    public readonly models = {
      generateContent: generateContentMock,
      generateContentStream: generateContentStreamMock,
    };

    public constructor(_options: { apiKey: string }) {}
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

async function statementsOf(
  run: (onSettlement: (statement: IProviderCallStatement) => void) => Promise<unknown>,
): Promise<IProviderCallStatement[]> {
  const states: IProviderCallStatement[] = [];
  await run((statement) => states.push(statement));
  return states;
}

const inputMessages: TUniversalMessage[] = [
  {
    id: 'msg-1',
    state: 'complete' as const,
    role: 'user',
    content: 'hello',
    timestamp: new Date(),
  },
];

describe('GeminiProvider - provider request ID (non-stream)', () => {
  beforeEach(() => {
    generateContentMock.mockReset();
    generateContentStreamMock.mockReset();
  });

  it('states the Gemini responseId as the statement requestId, not on the reply', async () => {
    generateContentMock.mockResolvedValue({
      responseId: 'resp_abc123',
      candidates: [{ content: { parts: [{ text: 'hi' }] } }],
    });

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    let result: TUniversalMessage | undefined;
    const states = await statementsOf(async (onSettlement) => {
      result = await provider.chat(inputMessages, { model: 'gemini-pro', onSettlement });
    });

    expect(states).toHaveLength(1);
    expect(states[0]?.requestId).toBe('resp_abc123');
    expect(result?.metadata?.providerRequestId).toBeUndefined();
  });

  it('states no requestId when the SDK returns no responseId', async () => {
    generateContentMock.mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'hi' }] } }],
    });

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    const states = await statementsOf((onSettlement) =>
      provider.chat(inputMessages, { model: 'gemini-pro', onSettlement }),
    );

    expect(states).toHaveLength(1);
    expect(states[0]).not.toHaveProperty('requestId');
  });
});

describe('GeminiProvider - provider request ID (stream)', () => {
  beforeEach(() => {
    generateContentMock.mockReset();
    generateContentStreamMock.mockReset();
  });

  async function drain(
    provider: GeminiProvider,
    onSettlement: (statement: IProviderCallStatement) => void,
  ): Promise<TUniversalMessage[]> {
    const chunks: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream(inputMessages, {
      model: 'gemini-pro',
      onSettlement,
    })) {
      chunks.push(chunk);
    }
    return chunks;
  }

  it('states the first non-empty responseId seen across stream chunks and stamps no chunk', async () => {
    generateContentStreamMock.mockResolvedValue(
      (async function* () {
        yield { text: 'Hello' };
        yield { responseId: 'resp_first', text: ' world' };
        yield { responseId: 'resp_second', text: '!' };
      })(),
    );

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    let chunks: TUniversalMessage[] = [];
    const states = await statementsOf(async (onSettlement) => {
      chunks = await drain(provider, onSettlement);
    });

    expect(chunks).toHaveLength(3);
    expect(chunks.every((chunk) => chunk.metadata?.providerRequestId === undefined)).toBe(true);
    expect(states).toHaveLength(1);
    expect(states[0]?.requestId).toBe('resp_first');
  });

  it('states no requestId when no chunk carries one', async () => {
    generateContentStreamMock.mockResolvedValue(
      (async function* () {
        yield { text: 'Hello' };
      })(),
    );

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    const states = await statementsOf((onSettlement) => drain(provider, onSettlement));

    expect(states[0]).not.toHaveProperty('requestId');
  });

  it('states the usage of the stream and leaves the assembled reply bare when chat() consumes onTextDelta', async () => {
    generateContentStreamMock.mockResolvedValue(
      (async function* () {
        yield {
          responseId: 'r1',
          candidates: [{ content: { parts: [{ text: 'checking' }] } }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        };
        yield {
          responseId: 'r1',
          candidates: [
            { content: { parts: [{ functionCall: { id: 'call_1', name: 'lookup', args: {} } }] } },
          ],
        };
      })(),
    );

    const provider = new GeminiProvider({ apiKey: 'test-key' });
    let result: TUniversalMessage | undefined;
    const states = await statementsOf(async (onSettlement) => {
      result = await provider.chat(inputMessages, {
        model: 'gemini-pro',
        onTextDelta: vi.fn(),
        onSettlement,
      });
    });

    expect(result?.metadata).toBeUndefined();
    expect(states).toHaveLength(1);
    expect(states[0]?.requestId).toBe('r1');
    expect(states[0]?.usage).toEqual({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });
});
