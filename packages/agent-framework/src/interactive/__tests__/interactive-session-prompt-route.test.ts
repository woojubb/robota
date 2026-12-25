import { describe, expect, it, vi } from 'vitest';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';

import { executePromptTurn } from '../interactive-session-prompt.js';
import { createRestrictedWorkspaceProjectAccess } from '../../workspace-trust/index.js';

import type { TExecutionProvider } from '@robota-sdk/agent-core';
import type { Session } from '@robota-sdk/agent-session';
import type { IPromptTurnContext } from '../interactive-session-prompt.js';

function turnContext(session: object): IPromptTurnContext {
  return {
    stop: new AbortController().signal,
    getSession: () => session as Session,
    getCwd: () => '/tmp',
    getProjectAccess: () => createRestrictedWorkspaceProjectAccess('identity-unavailable'),
    getHistory: () => [],
    getContextReferences: () => [],
    getActiveTools: () => [],
    recordContextReferenceUsage: () => undefined,
    recordPromptContextReferences: () => undefined,
    beginEditCheckpointTurn: async () => undefined,
    flushStreaming: () => undefined,
    clearStreaming: () => undefined,
    getStreamingText: () => '',
    onComplete: () => undefined,
    onInterrupted: () => undefined,
    onError: (error) => {
      throw error;
    },
    onContextUpdate: () => undefined,
    onWorkspaceUpdated: () => undefined,
  };
}

function sessionOn(provider: TExecutionProvider) {
  return {
    getExecutionProvider: () => provider,
    getEventService: () => ({ subscribe: () => undefined, unsubscribe: () => undefined }),
    getHistory: () => [],
    getContextState: () => ({
      maxTokens: 100,
      usedTokens: 0,
      usedPercentage: 0,
      remainingPercentage: 100,
    }),
    getModelId: () => 'model',
    run: vi.fn(async () => 'answer'),
  };
}

describe('the prompt runner', () => {
  it.each([
    ['a model-step provider', () => createScriptedProvider([]).provider],
    ['a managed provider', () => createScriptedManagedProvider([], { name: 'managed' }).provider],
  ])('hands the turn to Session.run with %s: one call path', async (_name, make) => {
    const session = sessionOn(make());
    await executePromptTurn('hello', undefined, undefined, turnContext(session));
    expect(session.run).toHaveBeenCalledOnce();
    expect(session.run).toHaveBeenCalledWith('hello', undefined);
  });
});
