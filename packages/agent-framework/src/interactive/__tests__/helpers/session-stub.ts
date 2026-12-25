/**
 * A minimal `Session` for tests that construct an `InteractiveSession`.
 *
 * Shared, because copies drift apart: one that stubs `shutdown` as resolving a TURN HANDLE, which
 * `Session.shutdown` does not return, goes unnoticed while no case reads it — and a stub that
 * disagrees with the thing it stands in for is a test passing about something else.
 *
 * `overrides` is where a case says what it actually cares about; everything else answers the way a
 * real session would for a test that never exercises it.
 */

import { vi } from 'vitest';

import type { TSubmitFn } from '../../interactive-session-execution-contracts.js';
import type { IExecutionResult } from '@robota-sdk/agent-interface/session';
import type { Session } from '@robota-sdk/agent-session';

/** What a turn resolves to when a case does not care about the content. */
export const EMPTY_TURN_RESULT: IExecutionResult = {
  response: '',
  history: [],
  toolSummaries: [],
  contextState: { usedTokens: 0, maxTokens: 0, usedPercentage: 0, remainingPercentage: 100 },
};

/**
 * A `TSubmitFn` for a case that does not exercise submission.
 *
 * `TSubmitFn` promises a handle, so `async () => {}` does not stand in for it: a stub that answers
 * with nothing would describe a submission shape the code does not have.
 */
export const stubSubmit: TSubmitFn = async () => ({
  turnId: 'stub-turn',
  completed: Promise.resolve(EMPTY_TURN_RESULT),
});

export function createSessionStub(overrides: Partial<Session> = {}): Session {
  return {
    assertInputAllowed: vi.fn(),
    getConversationSnapshot: () => ({
      id: overrides.getSessionId?.() ?? 'session_stub',
      cwd: overrides.getCwd?.() ?? '/workspace',
      messages: overrides.getHistory?.() ?? [],
    }),
    getSessionId: () => 'session_stub',
    getHistory: () => [],
    getSystemMessage: () => 'system',
    getSystemPromptManifest: () => undefined,
    getToolSchemas: () => [],
    getContextState: () => ({
      usedTokens: 0,
      maxTokens: 100,
      usedPercentage: 0,
      remainingPercentage: 100,
    }),
    abort: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
    injectRawMessage: vi.fn(),
    syncContextFromHistory: vi.fn(),
    ...overrides,
  } as unknown as Session;
}
