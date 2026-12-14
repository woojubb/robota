/**
 * Requests made beside a run cross the session's one call path: the provider they are given
 * answers, the call is observed once with its purpose, and the observation reaches the host the way
 * a round's does.
 */

import { randomUUID } from 'node:crypto';

import { clearRegisteredToolProfiles, registerToolPermissionProfile } from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Session } from '../session.js';

import type { ISessionCommonOptions } from '../session-types.js';
import type {
  IAIProvider,
  IChatOptions,
  TProviderCallObservation,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

const sessions: Session[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
  clearRegisteredToolProfiles();
});
beforeEach(() => {
  registerToolPermissionProfile('Bash', {
    argument: { key: 'command', kind: 'command' },
    riskClass: 'execute',
  });
});

function provider(name: string, content: string): IAIProvider & { requests: IChatOptions[] } {
  const requests: IChatOptions[] = [];
  return {
    name,
    version: '1',
    supportsTools: () => true,
    validateConfig: () => true,
    generateResponse: vi.fn(),
    requests,
    async chat(_messages: TUniversalMessage[], options: IChatOptions = {}) {
      requests.push(options);
      options.onSettlement?.({
        usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150 },
        cost: { status: 'unknown', reason: 'no-rate' },
      });
      return {
        id: randomUUID(),
        role: 'assistant',
        content,
        state: 'complete',
        timestamp: new Date(),
      } as TUniversalMessage;
    },
  } as IAIProvider & { requests: IChatOptions[] };
}

function fixture(main: IAIProvider, options: Partial<ISessionCommonOptions> = {}) {
  const observed: TProviderCallObservation[] = [];
  const session = new Session({
    hookTypeExecutors: [],
    cwd: process.cwd(),
    tools: [],
    provider: main,
    model: 'claude-sonnet-4-6',
    systemMessage: 'system',
    terminal: {
      write: vi.fn(),
      writeLine: vi.fn(),
      writeMarkdown: vi.fn(),
      writeError: vi.fn(),
      prompt: vi.fn(),
      select: vi.fn(),
      spinner: () => ({ stop: vi.fn(), update: vi.fn() }),
    },
    onProviderCall: (observation) => observed.push(observation),
    ...options,
  });
  sessions.push(session);
  return { session, observed };
}

describe('Session side calls', () => {
  it('observes a compaction as one side call and hands it to onProviderCall', async () => {
    const main = provider('main', 'a summary');
    const { session, observed } = fixture(main);
    session.injectMessage('user', 'an earlier request');
    session.injectMessage('assistant', 'an earlier answer');

    await session.compact();

    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      kind: 'call',
      source: { kind: 'side', purpose: 'compaction' },
      disposition: 'invoked',
      outcome: 'success',
      providerId: 'main',
      modelId: 'claude-sonnet-4-6',
      usage: { provenance: 'complete', promptTokens: 120, completionTokens: 30, totalTokens: 150 },
    });
    expect(main.requests).toHaveLength(1);
  });

  it('answers a side call on the provider it is given and observes it by purpose', async () => {
    const main = provider('main', 'unused');
    const other = provider('other', 'advice');
    const { session, observed } = fixture(main);

    const reply = await session.sideCall('advisor', {
      provider: other,
      messages: [
        {
          id: randomUUID(),
          role: 'user',
          content: 'what next?',
          state: 'complete',
          timestamp: new Date(),
        },
      ],
      options: { model: 'gpt-4o-mini' },
    });

    expect(reply.content).toBe('advice');
    expect(main.requests).toHaveLength(0);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      source: { kind: 'side', purpose: 'advisor' },
      providerId: 'other',
      modelId: 'gpt-4o-mini',
    });
  });

  it('gives the auto-mode classifier the port, and its verdict request is observed', async () => {
    const main = provider('main', '{"decision":"allow","reason":"ordinary"}');
    const classify = vi.fn(async (_call, sideCall) => {
      const reply = await sideCall('permission-classifier', {
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            content: 'judge this',
            state: 'complete',
            timestamp: new Date(),
          },
        ],
        options: { toolChoice: 'none', maxTokens: 50 },
      });
      return JSON.parse(String(reply.content));
    });
    const { session, observed } = fixture(main, {
      permissionMode: 'auto',
      permissionClassifier: { classify },
    });

    await expect(session.checkToolPermission('Bash', { command: 'npm install' })).resolves.toBe(
      true,
    );

    expect(classify).toHaveBeenCalledOnce();
    expect(main.requests).toHaveLength(1);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      source: { kind: 'side', purpose: 'permission-classifier' },
      providerId: 'main',
    });
  });

  it('judges on the new provider with the new model after the session swaps its provider', async () => {
    const main = provider('main', 'unused');
    const next = provider('next', '{"decision":"allow","reason":"ordinary"}');
    // The classifier fixed its model when the session was created, as the real one does.
    const classify = vi.fn(async (_call, sideCall) => {
      const reply = await sideCall('permission-classifier', {
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            content: 'judge this',
            state: 'complete',
            timestamp: new Date(),
          },
        ],
        options: { model: 'claude-sonnet-4-6', toolChoice: 'none', maxTokens: 50 },
      });
      return JSON.parse(String(reply.content));
    });
    const { session, observed } = fixture(main, {
      permissionMode: 'auto',
      permissionClassifier: { classify },
    });

    session.swapProvider(next, 'gpt-4o-mini');
    await expect(session.checkToolPermission('Bash', { command: 'npm install' })).resolves.toBe(
      true,
    );

    expect(main.requests).toHaveLength(0);
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0]!.model).toBe('gpt-4o-mini');
    expect(observed[0]).toMatchObject({ providerId: 'next', modelId: 'gpt-4o-mini' });
  });

  it('refuses a side call on a managed provider with a capability refusal', async () => {
    const { session, observed } = fixture(provider('main', 'x'));
    const managed = {
      kind: 'managed-run',
      name: 'native',
      version: '1',
      continuation: { mode: 'fresh' },
      run: vi.fn(),
      validateConfig: () => true,
    };
    await expect(
      session.sideCall('advisor', { provider: managed as never, messages: [], options: {} }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'modelRequests',
    });
    expect(observed).toEqual([]);
  });
});
