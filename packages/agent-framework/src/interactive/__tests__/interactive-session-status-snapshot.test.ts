/**
 * One status read for every client: the terminal, desktop and browser clients render the
 * session's model, permission mode, effort and context from the same snapshot.
 */

import { describe, expect, it, vi } from 'vitest';

import { InteractiveSession } from '../interactive-session.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type { TInteractiveSessionOptions } from '../interactive-session.js';
import type { IGoalState } from '@robota-sdk/agent-interface/session';

const testHost = createTestFrameworkHost();

const CAPABILITIES = {
  modelRequests: true,
  requestOptions: true,
  replyStreaming: true,
  compaction: true,
  reconfiguration: true,
  parkedApprovals: true,
  continuation: 'history',
} as const;

function mockSession(): Record<string, unknown> {
  return {
    run: vi.fn(),
    abort: vi.fn(),
    getHistory: vi.fn().mockReturnValue([]),
    getContextState: vi
      .fn()
      .mockReturnValue({ usedPercentage: 12, usedTokens: 1200, maxTokens: 10000, remainingPercentage: 88 }),
    getSessionId: vi.fn().mockReturnValue('s-1'),
    getModelId: vi.fn().mockReturnValue('claude-sonnet-5'),
    getPermissionMode: vi.fn().mockReturnValue('acceptEdits'),
    getModelEffort: vi.fn().mockReturnValue('high'),
    getExecutionCapabilities: vi.fn().mockReturnValue(CAPABILITIES),
    getEventService: vi.fn().mockReturnValue({ subscribe: vi.fn(), unsubscribe: vi.fn() }),
    getSystemMessage: vi.fn().mockReturnValue(''),
    getToolSchemas: vi.fn().mockReturnValue([]),
  };
}

describe('InteractiveSession.getStatusSnapshot', () => {
  it('reads the session, model, settings and context in one snapshot', () => {
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession() as never,
      cwd: '/tmp',
      sessionName: 'parity-test',
    });
    expect(session.getStatusSnapshot()).toEqual({
      sessionId: 's-1',
      sessionName: 'parity-test',
      model: 'claude-sonnet-5',
      permissionMode: 'acceptEdits',
      effort: 'high',
      context: { usedPercentage: 12, usedTokens: 1200, maxTokens: 10000, remainingPercentage: 88 },
      goal: null,
      capabilities: CAPABILITIES,
      workspace: { name: 'tmp', path: '/tmp' },
    });
  });

  it('reports no workspace when the session has no cwd set', () => {
    // `cwd` is a required option; a JavaScript consumer is not type-checked and can still omit it.
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession() as never,
    } as unknown as TInteractiveSessionOptions);
    expect(session.getStatusSnapshot()).not.toHaveProperty('workspace');
  });

  it('carries the goal being pursued, so every client can show its progress', () => {
    const session = new InteractiveSession({ host: testHost, session: mockSession() as never, cwd: '/tmp' });
    const goal: IGoalState = {
      id: 'g',
      objective: 'Make the tests pass',
      status: 'active',
      iterations: 2,
      maxIterations: 10,
      startedAt: '2026-09-26T00:00:00Z',
      progress: [],
    };
    vi.spyOn(session, 'getGoalState').mockReturnValue(goal);
    expect(session.getStatusSnapshot().goal).toEqual(goal);
  });

  it('leaves the name out of an unnamed session', () => {
    const session = new InteractiveSession({ host: testHost, session: mockSession() as never, cwd: '/tmp' });
    expect(session.getStatusSnapshot()).not.toHaveProperty('sessionName');
  });

  it('reports setupRequired when constructed with it, so a client shows a setup screen', () => {
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession() as never,
      cwd: '/tmp',
      setupRequired: true,
    });
    expect(session.getStatusSnapshot().setupRequired).toBe(true);
  });

  it('leaves setupRequired out for every ordinary session (absent, never false)', () => {
    const session = new InteractiveSession({ host: testHost, session: mockSession() as never, cwd: '/tmp' });
    expect(session.getStatusSnapshot()).not.toHaveProperty('setupRequired');
  });
});
