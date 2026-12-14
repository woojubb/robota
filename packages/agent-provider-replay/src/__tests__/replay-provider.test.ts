import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect } from 'vitest';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';

import { ReplayProvider } from '../replay-provider.js';
import { SessionLogPayloadResolutionError } from '@robota-sdk/agent-session';
import { NodeExternalPayloadSource } from '@robota-sdk/agent-session/node';

interface IRecordedToolCall {
  id: string;
  function: { name: string; arguments: string };
}

// Raw persisted input, including references: the provider owns hydration and decoding.
function line(event: string, data: Record<string, unknown>): unknown {
  return {
    ...data,
    schemaVersion: 1,
    timestamp: '2026-06-28T00:00:00.000Z',
    sessionId: 's1',
    event,
  };
}

describe('ReplayProvider', () => {
  it('replays recorded normalized responses in order, then errors when exhausted', async () => {
    const entries = [
      line('provider_request', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        provider: 'replay',
        model: 'recorded-model',
        effort: 'high',
        messages: [
          {
            id: 'u1',
            role: 'user',
            content: 'Hello',
            timestamp: '2026-06-28T00:00:00.000Z',
            state: 'complete',
          },
        ],
        tools: [],
      }),
      line('provider_response_normalized', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        toolCallsCount: 0,
        response: {
          role: 'assistant',
          content: 'Hi!',
          id: 'a1',
          timestamp: '2026-06-28T00:00:01.000Z',
          state: 'complete',
        },
      }),
    ];
    const provider = new ReplayProvider({ entries });

    expect(provider.recordedResponseCount).toBe(1);
    const res = await provider.chat([]);
    expect(res.role).toBe('assistant');
    expect(res.content).toBe('Hi!');
    expect(res.timestamp).toBeInstanceOf(Date);
    await expect(provider.chat([])).rejects.toThrow(/exhausted/);
  });

  it('states the usage a recorded reply committed, with no cost, and states nothing for a reply that recorded none', async () => {
    const reply = (id: string, metadata?: Record<string, unknown>) =>
      line('provider_response_normalized', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        toolCallsCount: 0,
        response: {
          role: 'assistant',
          content: id,
          id,
          timestamp: '2026-06-28T00:00:01.000Z',
          state: 'complete',
          ...(metadata ? { metadata } : {}),
        },
      });
    const provider = new ReplayProvider({
      entries: [
        reply('counted', { usageProvenance: 'complete', inputTokens: 12, outputTokens: 4 }),
        reply('cut-short', { usageProvenance: 'partial', inputTokens: 7 }),
        reply('uncounted'),
      ],
    });
    const stated: IProviderCallStatement[] = [];
    const options = { onSettlement: (statement: IProviderCallStatement) => stated.push(statement) };

    await provider.chat([], options);
    await provider.chat([], options);
    await provider.chat([], options);

    const unknown = { status: 'unknown', reason: 'not-reported' };
    expect(stated).toEqual([
      { usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 }, cost: unknown },
      { usage: { promptTokens: 7, incomplete: true }, cost: unknown },
      { cost: unknown },
    ]);
  });

  it('answers model limits from the models the profile states, and from nothing else', () => {
    const stated = new ReplayProvider({
      entries: [],
      models: { 'replayed-model': { contextWindow: 64_000 } },
    });
    expect(stated.modelLimits('replayed-model')).toEqual({ contextWindow: 64_000 });
    expect(stated.modelLimits('other-model')).toBeUndefined();
    expect(new ReplayProvider({ entries: [] }).modelLimits('replayed-model')).toBeUndefined();
  });

  it('replays a tool-call turn, then the final completion', async () => {
    const entries = [
      line('provider_response_normalized', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        toolCallsCount: 1,
        response: {
          role: 'assistant',
          content: '',
          id: 'a1',
          timestamp: '2026-06-28T00:00:01.000Z',
          state: 'complete',
          toolCalls: [{ id: 't1', type: 'function', function: { name: 'Read', arguments: '{}' } }],
        },
      }),
      line('provider_response_normalized', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 1,
        toolCallsCount: 0,
        response: {
          role: 'assistant',
          content: 'Done.',
          id: 'a2',
          timestamp: '2026-06-28T00:00:02.000Z',
          state: 'complete',
        },
      }),
    ];
    const provider = new ReplayProvider({ entries });

    const first = await provider.chat([]);
    const toolCalls = (first as { toolCalls?: IRecordedToolCall[] }).toolCalls;
    expect(toolCalls?.[0]?.function.name).toBe('Read');

    const second = await provider.chat([]);
    expect(second.content).toBe('Done.');
  });

  it('does not replay valid non-substrate events (observability/text_delta/user)', () => {
    const history = [
      {
        id: 'a1',
        role: 'assistant',
        content: 'observability-only',
        timestamp: '2026-06-28T00:00:01.000Z',
        state: 'complete',
      },
    ];
    const entries = [
      line('text_delta', { delta: 'x' }),
      line('user', { content: 'hi' }),
      line('assistant', {
        content: 'observability-only',
        historyLength: history.length,
        estimatedChars: JSON.stringify(history).length,
        history,
        historyStructure: [
          {
            role: 'assistant',
            contentLength: 'observability-only'.length,
            hasToolCalls: false,
            toolCallNames: [],
          },
        ],
      }),
    ];
    expect(new ReplayProvider({ entries }).recordedResponseCount).toBe(0);
  });

  it('chatStream yields the recorded response', async () => {
    const entries = [
      line('provider_response_normalized', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        toolCallsCount: 0,
        response: {
          role: 'assistant',
          content: 'streamed',
          id: 'a1',
          timestamp: '2026-06-28T00:00:01.000Z',
          state: 'complete',
        },
      }),
    ];
    const provider = new ReplayProvider({ entries });
    const chunks = [];
    for await (const chunk of provider.chatStream([])) chunks.push(chunk);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toBe('streamed');
  });

  it('direct construction rejects an unresolved consumed response', () => {
    const entries = [
      line('provider_response_normalized', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        toolCallsCount: 0,
        response: {
          kind: 'external-payload',
          encoding: 'json',
          sha256: 'a'.repeat(64),
          byteLength: 10,
          relativePath: 's1.payloads/response.json',
        },
      }),
    ];

    expect(() => new ReplayProvider({ entries })).toThrowError(
      expect.objectContaining<Partial<SessionLogPayloadResolutionError>>({
        name: 'SessionLogPayloadResolutionError',
        code: 'UNRESOLVED_REFERENCE',
      }),
    );
  });

  it('direct construction hydrates nested response references with an explicit base', async () => {
      const baseDirectory = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-replay-provider-')));
      try {
        const serialized = JSON.stringify('hydrated content');
        const sha256 = createHash('sha256').update(serialized).digest('hex');
        writeFileSync(join(baseDirectory, 'content.json'), serialized);
        const entries = [
          line('provider_response_normalized', {
            executionId: 'e1',
            conversationId: 'c1',
            round: 0,
            toolCallsCount: 0,
            response: {
              role: 'assistant',
              id: 'a1',
              timestamp: '2026-08-15T00:00:00.000Z',
              state: 'complete',
              content: {
                kind: 'external-payload',
                encoding: 'json',
                sha256,
                byteLength: Buffer.byteLength(serialized),
                relativePath: 'content.json',
              },
            },
          }),
        ];

        const provider = new ReplayProvider({
          entries,
          externalPayloadSource: new NodeExternalPayloadSource(baseDirectory, { sealing: 'plain' }),
        });

        await expect(provider.chat([])).resolves.toEqual(
          expect.objectContaining({ role: 'assistant', content: 'hydrated content' }),
        );
      } finally {
        rmSync(baseDirectory, { recursive: true, force: true });
      }
  });

  it('rejects unresolved references outside normalized response events', () => {
    const entries = [
      line('tool_execution_result', {
        executionId: 'e1',
        conversationId: 'c1',
        round: 0,
        batchId: 'b1',
        index: 0,
        toolName: 'Read',
        toolCallId: 't1',
        success: true,
        result: {
          kind: 'external-payload',
          encoding: 'json',
          sha256: 'a'.repeat(64),
          byteLength: 10,
          relativePath: 'missing.json',
        },
      }),
    ];

    expect(() => new ReplayProvider({ entries })).toThrowError(
      expect.objectContaining<Partial<SessionLogPayloadResolutionError>>({
        name: 'SessionLogPayloadResolutionError',
        code: 'UNRESOLVED_REFERENCE',
      }),
    );
  });
});
