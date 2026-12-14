import { describe, expect, it } from 'vitest';
import type { TUniversalMessage } from '../interfaces/messages';
import { readTokenUsageFromMessage } from '../context/token-usage';
import { readCallUsage } from '../context/call-cost';
import {
  COMMITTED_USAGE_KEYS,
  collectAssistantUsageMetadata,
  committedUsageMetadata,
  readCommittedUsage,
  withCommittedUsage,
} from './execution-usage';

function assistantWith(
  usage: Record<string, number>,
  metadata: TUniversalMessage['metadata'] = {},
): TUniversalMessage {
  return {
    id: 'assistant_cache',
    role: 'assistant',
    content: 'done',
    state: 'complete',
    timestamp: new Date(),
    metadata: { ...usage, ...metadata },
  } as TUniversalMessage;
}

describe('collectAssistantUsageMetadata', () => {
  it('normalizes Gemini-style metadata prompt/completion fields without provider branches', () => {
    const message: TUniversalMessage = {
      id: 'assistant_2',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
      metadata: { promptTokens: 20, completionTokens: 5, totalTokens: 25 },
    };

    expect(collectAssistantUsageMetadata(message)).toEqual({
      inputTokens: 20,
      outputTokens: 5,
      usage: { totalTokens: 25, inputTokens: 20, outputTokens: 5 },
    });
  });

  it('normalizes Anthropic-style metadata input/output fields', () => {
    const message: TUniversalMessage = {
      id: 'assistant_3',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
      metadata: { inputTokens: 30, outputTokens: 7 },
    };

    expect(collectAssistantUsageMetadata(message)).toEqual({
      inputTokens: 30,
      outputTokens: 7,
      usage: { totalTokens: 37, inputTokens: 30, outputTokens: 7 },
    });
  });

  it('normalizes nested usage objects persisted in metadata', () => {
    const message: TUniversalMessage = {
      id: 'assistant_4',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
      metadata: {
        usage: {
          promptTokens: 40,
          completionTokens: 9,
          totalTokens: 49,
        },
      },
    };

    expect(collectAssistantUsageMetadata(message)).toEqual({
      inputTokens: 40,
      outputTokens: 9,
      usage: { totalTokens: 49, inputTokens: 40, outputTokens: 9 },
    });
  });

  it('ignores malformed usage metadata instead of inventing estimates', () => {
    const message: TUniversalMessage = {
      id: 'assistant_5',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
      metadata: { usage: 'not-json' },
    };

    expect(collectAssistantUsageMetadata(message)).toBeUndefined();
  });

  it('carries the prompt-cache read a provider reported on its message usage', () => {
    const message = assistantWith({
      promptTokens: 1000,
      completionTokens: 20,
      totalTokens: 1020,
      cacheReadTokens: 800,
    });

    expect(readTokenUsageFromMessage(message)).toEqual({
      inputTokens: 1000,
      outputTokens: 20,
      totalTokens: 1020,
      cacheReadTokens: 800,
    });
    expect(collectAssistantUsageMetadata(message)).toEqual({
      inputTokens: 1000,
      outputTokens: 20,
      cacheReadTokens: 800,
      usage: { totalTokens: 1020, inputTokens: 1000, outputTokens: 20, cacheReadTokens: 800 },
    });
  });

  it('carries the cache write beside the read, and drops both when together they exceed the input', () => {
    const message = assistantWith({
      promptTokens: 1000,
      completionTokens: 20,
      cacheReadTokens: 600,
      cacheWriteTokens: 300,
    });
    expect(collectAssistantUsageMetadata(message)).toMatchObject({
      cacheReadTokens: 600,
      cacheWriteTokens: 300,
      usage: { cacheReadTokens: 600, cacheWriteTokens: 300 },
    });

    const tooMuch = collectAssistantUsageMetadata(
      assistantWith({
        promptTokens: 1000,
        completionTokens: 20,
        cacheReadTokens: 600,
        cacheWriteTokens: 401,
      }),
    );
    expect(tooMuch).not.toHaveProperty('cacheReadTokens');
    expect(tooMuch).not.toHaveProperty('cacheWriteTokens');
  });

  it('keeps a reported zero cache read and adds no key when none, or no valid one, was reported', () => {
    const zero = assistantWith({ promptTokens: 10, completionTokens: 2, cacheReadTokens: 0 });
    expect(collectAssistantUsageMetadata(zero)).toMatchObject({ cacheReadTokens: 0 });

    const beyondInput = assistantWith({
      promptTokens: 10,
      completionTokens: 2,
      cacheReadTokens: 11,
    });
    expect(collectAssistantUsageMetadata(beyondInput)).not.toHaveProperty('cacheReadTokens');

    const none = collectAssistantUsageMetadata(
      assistantWith({ promptTokens: 10, completionTokens: 2 }),
    );
    expect(none).not.toHaveProperty('cacheReadTokens');
    expect(none?.usage).not.toHaveProperty('cacheReadTokens');
  });

  it('reads the cache read back from committed metadata', () => {
    const committed: TUniversalMessage = {
      id: 'assistant_committed',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
      metadata: {
        ...committedUsageMetadata(
          readCallUsage({
            promptTokens: 50,
            completionTokens: 5,
            totalTokens: 55,
            cacheReadTokens: 30,
          }),
        ),
      },
    };

    expect(readTokenUsageFromMessage(committed)).toMatchObject({
      inputTokens: 50,
      cacheReadTokens: 30,
    });
  });
});

describe('committedUsageMetadata', () => {
  it('records a consistent triple as complete, with its cache parts', () => {
    expect(
      committedUsageMetadata(
        readCallUsage({
          promptTokens: 20,
          completionTokens: 5,
          totalTokens: 25,
          cacheReadTokens: 8,
        }),
      ),
    ).toEqual({
      inputTokens: 20,
      outputTokens: 5,
      totalTokens: 25,
      cacheReadTokens: 8,
      usage: { totalTokens: 25, inputTokens: 20, outputTokens: 5, cacheReadTokens: 8 },
      usageProvenance: 'complete',
    });
  });

  it('records usage whose total was omitted as their sum, marked partial', () => {
    expect(
      committedUsageMetadata(readCallUsage({ promptTokens: 100, completionTokens: 10 })),
    ).toMatchObject({
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
      usageProvenance: 'partial',
    });
  });

  it('records usage whose total disagrees with its parts as their sum, marked partial', () => {
    expect(
      committedUsageMetadata(
        readCallUsage({ promptTokens: 100, completionTokens: 10, totalTokens: 999 }),
      ),
    ).toMatchObject({
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
      usageProvenance: 'partial',
    });
  });

  it('records only the provenance when no counts were stated', () => {
    expect(committedUsageMetadata({ provenance: 'absent' })).toEqual({ usageProvenance: 'absent' });
  });
});

describe('withCommittedUsage and readCommittedUsage', () => {
  const adapterReply = (): TUniversalMessage =>
    ({
      id: 'adapter-reply',
      role: 'assistant',
      content: 'done',
      state: 'complete',
      timestamp: new Date(),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      metadata: {
        inputTokens: 999,
        promptTokens: 999,
        usageProvenance: 'complete',
        usage: '{"promptTokens":999}',
        providerRequestId: 'kept',
      },
    }) as TUniversalMessage;

  it('writes the stated usage and removes every usage key the adapter left, without mutating it', () => {
    const reply = adapterReply();
    const before = structuredClone(reply);
    const committed = withCommittedUsage(
      reply,
      readCallUsage({
        promptTokens: 20,
        completionTokens: 5,
        totalTokens: 25,
        cacheWriteTokens: 4,
      }),
    );

    expect(reply).toEqual(before);
    expect(committed).not.toBe(reply);
    expect(committed).not.toHaveProperty('usage');
    expect(committed.metadata).toMatchObject({
      inputTokens: 20,
      outputTokens: 5,
      totalTokens: 25,
      cacheWriteTokens: 4,
      usageProvenance: 'complete',
      providerRequestId: 'kept',
    });
    expect(committed.metadata).not.toHaveProperty('promptTokens');
    expect(readCommittedUsage(committed)).toEqual({
      provenance: 'complete',
      promptTokens: 20,
      completionTokens: 5,
      totalTokens: 25,
      cacheWriteTokens: 4,
    });
  });

  it('commits absent usage as no usage keys at all, whatever the adapter left on its reply', () => {
    const committed = withCommittedUsage(adapterReply(), { provenance: 'absent' });

    for (const key of COMMITTED_USAGE_KEYS) expect(committed.metadata).not.toHaveProperty(key);
    expect(committed).not.toHaveProperty('usage');
    expect(readCommittedUsage(committed)).toEqual({ provenance: 'absent' });
  });

  it('adds no metadata to a reply that had none and states no usage', () => {
    const bare = {
      id: 'b',
      role: 'assistant',
      content: 'x',
      state: 'complete',
      timestamp: new Date(),
    };
    expect(
      withCommittedUsage(bare as TUniversalMessage, { provenance: 'absent' }),
    ).not.toHaveProperty('metadata');
  });

  it('reads a partial commit as partial and never as complete', () => {
    const committed = withCommittedUsage(
      adapterReply(),
      readCallUsage({ promptTokens: 100, completionTokens: 10, totalTokens: 999 }),
    );

    expect(readCommittedUsage(committed)).toEqual({
      provenance: 'partial',
      promptTokens: 100,
      completionTokens: 10,
    });
  });

  it("reads counts without the engine's provenance marker as absent", () => {
    expect(
      readCommittedUsage({
        ...adapterReply(),
        metadata: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      }),
    ).toEqual({ provenance: 'absent' });
  });
});
