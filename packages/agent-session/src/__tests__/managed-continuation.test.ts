import { describe, expect, it } from 'vitest';
import type { IManagedRunProvider, IToolSchema, TUniversalMessage } from '@robota-sdk/agent-core';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { ManagedContinuation } from '../managed-continuation.js';

const provider = (): IManagedRunProvider =>
  createScriptedManagedProvider([], { name: 'unit', continuation: 'live-process' }).provider;

const system: TUniversalMessage = {
  id: 'system',
  role: 'system',
  content: 'S',
  timestamp: new Date(0),
  state: 'complete',
};
const user: TUniversalMessage = {
  id: 'user',
  role: 'user',
  content: 'hi',
  timestamp: new Date(0),
  state: 'complete',
};
const tool: IToolSchema = {
  name: 'act',
  description: 'act',
  parameters: { type: 'object', properties: {} },
};

function commit(live: ManagedContinuation, p: IManagedRunProvider, settled: string[]): void {
  const fence = live.admit({
    sessionId: 'session',
    provider: p,
    model: 'm',
    history: [system],
    tools: [tool],
    hasStore: true,
  });
  live.begin(p, fence);
  live.commit(
    fence,
    {
      executionId: 'execution',
      outcome: 'completed',
      messageId: 'reply',
      frameIds: [],
      actionIds: settled,
    },
    { provider: p, model: 'm', history: [system, user], tools: [tool] },
  );
}

function admit(
  live: ManagedContinuation,
  over: { provider: IManagedRunProvider; model?: string; tools?: IToolSchema[] },
) {
  return () =>
    live.admit({
      sessionId: 'session',
      provider: over.provider,
      model: over.model ?? 'm',
      history: [system, user],
      tools: over.tools ?? [tool],
      hasStore: true,
    });
}

describe('ManagedContinuation admission causes', () => {
  it('refuses a different provider, model and tool projection with distinct messages', () => {
    const live = new ManagedContinuation();
    const p = provider();
    commit(live, p, ['a1']);
    expect(admit(live, { provider: provider() })).toThrow(
      'Managed continuation belongs to a different provider',
    );
    expect(admit(live, { provider: p, model: 'other' })).toThrow(
      'Managed continuation belongs to a different model',
    );
    expect(admit(live, { provider: p, tools: [] })).toThrow(
      'its tools changed since its native process started',
    );
    expect(admit(live, { provider: p })().binding).toMatchObject({
      revision: 1,
      actionFrontier: ['a1'],
    });
  });

  it('does not turn a repeated settled action into a continuation', () => {
    const live = new ManagedContinuation();
    const p = provider();
    commit(live, p, ['a1', 'a1']);
    expect(admit(live, { provider: p })).toThrow('its last turn did not end in a state');
  });
});
