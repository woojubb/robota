// @vitest-environment jsdom
/**
 * The GUI reducer folds the broadcast session events.
 *
 * `session_renamed` updates the surface's session name (co-driving titles follow the host rename);
 * `history_cleared` empties the reconstructed transcript (a clear performed by ANY surface refreshes
 * this one). A reducer with no case for either message would never learn the name and would leave a
 * cleared conversation rendered.
 */

import { renderHook } from '../../testing/product-provider.js';
import { act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSessionClient } from '../useSessionClient.js';

import type { TMakeSessionClient } from '../useSessionClient.js';
import type { TServerMessage } from '@robota-sdk/agent-transport';

function setup(): {
  result: { current: ReturnType<typeof useSessionClient> };
  deliver: (msg: TServerMessage) => void;
} {
  let onMessage: ((msg: TServerMessage) => void) | null = null;
  const makeClient: TMakeSessionClient = (callbacks) => {
    onMessage = callbacks.onMessage;
    return { connect: () => {}, disconnect: () => {}, send: () => {} };
  };
  const { result } = renderHook(() => useSessionClient(makeClient));
  return {
    result,
    deliver: (msg) => {
      act(() => onMessage?.(msg));
    },
  };
}

describe('GUI folds the broadcast session events', () => {
  it('retains wire order and dismisses only one of two equal notices in a batch', () => {
    const { result, deliver } = setup();
    act(() => {
      deliver({ type: 'protocol_error', message: 'same' });
      deliver({ type: 'error', message: 'provider failed' });
      deliver({ type: 'protocol_error', message: 'same' });
    });
    const notices = result.current.sessionNotices;
    expect(notices.map(({ message }) => message)).toEqual(['same', 'provider failed', 'same']);
    expect(new Set(notices.map(({ id }) => id)).size).toBe(3);
    act(() => result.current.dismissSessionNotice(notices[0]!.id));
    expect(result.current.sessionNotices).toEqual(notices.slice(1));
  });

  it('session_renamed updates the exposed session name', () => {
    const { result, deliver } = setup();
    expect(result.current.sessionName).toBeNull();

    deliver({ type: 'session_renamed', event: { name: 'Renamed From Anywhere' } });

    expect(result.current.sessionName).toBe('Renamed From Anywhere');
  });

  it('history_cleared empties the transcript', () => {
    const { result, deliver } = setup();
    deliver({ type: 'user_message', content: 'hello' });
    deliver({ type: 'text_delta', delta: 'partial answer' });
    deliver({ type: 'complete', result: { response: 'partial answer' } } as TServerMessage);
    expect(result.current.messages.length).toBeGreaterThan(0);

    deliver({ type: 'history_cleared' });

    expect(result.current.messages).toEqual([]);
    expect(result.current.streamingText).toBe('');
  });

  it('a session error finalizes partial text, fails tools, and becomes visible', () => {
    const { result, deliver } = setup();
    deliver({
      type: 'tool_start',
      state: { toolName: 'Read', isRunning: true } as never,
    });
    deliver({ type: 'text_delta', delta: 'partial' });
    deliver({ type: 'error', message: 'provider failed' });

    expect(result.current.streamingText).toBe('');
    expect(result.current.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'partial' });
    expect(result.current.activeTools).toEqual([]);
    expect(result.current.messages.at(-2)).toMatchObject({
      role: 'tools',
      tools: [{ name: 'Read', status: 'error' }],
    });
    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      kind: 'session-error',
      message: 'provider failed',
    });
  });

  it('a coded error frame carries its classification onto the session notice', () => {
    const { result, deliver } = setup();
    deliver({
      type: 'error',
      message: 'Rate Limit Error: slow down',
      code: 'rate_limit',
      provider: 'anthropic',
      retryAfterSeconds: 30,
    });

    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      kind: 'session-error',
      message: 'Rate Limit Error: slow down',
      code: 'rate_limit',
      provider: 'anthropic',
      retryAfterSeconds: 30,
    });
  });

  it('an uncoded error frame carries no classification', () => {
    const { result, deliver } = setup();
    deliver({ type: 'error', message: 'provider failed' });

    const notice = result.current.sessionNotices.at(-1);
    expect(notice?.code).toBeUndefined();
    expect(notice?.provider).toBeUndefined();
    expect(notice?.retryAfterSeconds).toBeUndefined();
  });

  function statusWithModel(model: string): Extract<TServerMessage, { type: 'session_status' }> {
    return {
      type: 'session_status',
      status: {
        sessionId: 's',
        model,
        permissionMode: 'default',
        effort: 'auto',
        context: { usedPercentage: 3, usedTokens: 3, maxTokens: 100, remainingPercentage: 97 },
        goal: null,
        capabilities: {
          modelRequests: true,
          requestOptions: true,
          replyStreaming: true,
          compaction: true,
          reconfiguration: true,
          parkedApprovals: true,
          continuation: 'history',
        },
      },
    };
  }

  it('a model_unavailable notice captures the model from session status at creation time, not live later', () => {
    const { result, deliver } = setup();
    deliver(statusWithModel('model-a'));
    deliver({
      type: 'error',
      code: 'model_unavailable',
      message: 'No model available for provider "anthropic"',
      provider: 'anthropic',
    });

    expect(result.current.sessionNotices.at(-1)).toMatchObject({ model: 'model-a' });

    // The failure's own `get-status` reply (or the person switching models afterward) must not
    // rewrite an already-created notice — it would then blame the NEW model for the OLD failure.
    deliver(statusWithModel('model-b'));

    expect(result.current.sessionNotices.at(-1)).toMatchObject({ model: 'model-a' });
  });

  it('an error frame that names its own model wins over the session status', () => {
    const { result, deliver } = setup();
    deliver(statusWithModel('model-a'));
    deliver({
      type: 'error',
      code: 'model_unavailable',
      message: 'No model available for provider "anthropic"',
      provider: 'anthropic',
      model: 'model-x',
    });

    expect(result.current.sessionNotices.at(-1)).toMatchObject({ model: 'model-x' });
  });

  it('requests and receives the existing current-session usage report', () => {
    let onMessage: ((msg: TServerMessage) => void) | null = null;
    const wire: import('@robota-sdk/agent-transport').TClientMessage[] = [];
    const makeClient: TMakeSessionClient = (callbacks) => {
      onMessage = callbacks.onMessage;
      return {
        connect: () => {},
        disconnect: () => {},
        send: (message) => wire.push(message),
      };
    };
    const { result } = renderHook(() => useSessionClient(makeClient));

    act(() => result.current.requestCurrentSessionUsage());
    expect(wire).toContainEqual({ type: 'get-usage-report' });
    act(() =>
      onMessage?.({
        type: 'usage_report',
        report: {
          sessionId: 'current',
          totalTokens: 7,
          promptTokens: 5,
          completionTokens: 2,
          cost: { status: 'unknown' },
          bySource: [],
          timeline: [],
        },
      }),
    );
    expect(result.current.currentSessionUsageStatus).toBe('ready');
    expect(result.current.currentSessionUsageReport?.totalTokens).toBe(7);
  });
});

describe('personal usage request correlation', () => {
  it('keeps the latest request when replies arrive out of order', () => {
    let onMessage: ((msg: TServerMessage) => void) | null = null;
    const sent: Parameters<TMakeSessionClient>[0][] = [];
    const wire: import('@robota-sdk/agent-transport').TClientMessage[] = [];
    const makeClient: TMakeSessionClient = (callbacks) => {
      onMessage = callbacks.onMessage;
      sent.push(callbacks);
      return {
        connect: () => {},
        disconnect: () => {},
        send: (message) => wire.push(message),
      };
    };
    const { result } = renderHook(() => useSessionClient(makeClient));

    act(() => result.current.requestPersonalUsage('7d'));
    act(() => result.current.requestPersonalUsage('30d'));
    const first = wire[0];
    const second = wire[1];
    if (
      first?.type !== 'get-personal-usage-report' ||
      second?.type !== 'get-personal-usage-report'
    ) {
      throw new Error('expected personal usage requests');
    }
    const baseReport = {
      schemaVersion: 1 as const,
      generatedAt: '2026-09-06T03:00:00.000Z',
      timezone: 'UTC',
      interval: { startDate: '2026-08-08', endDate: '2026-09-06' },
      totals: {
        sessions: 0,
        turns: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cost: { status: 'unknown' as const },
      },
      daily: [],
      byModel: [],
      byProvider: [],
      bySurface: [],
      bySource: [],
      byActivity: [],
      sessionIds: [],
      coverage: {
        validSessions: 0,
        corruptSessions: 0,
        unsupportedSessions: 0,
        duplicateObservations: 0,
        invalidObservations: 0,
        unknownModelObservations: 0,
        unknownProviderObservations: 0,
        unknownSurfaceObservations: 0,
        corruptSessionIds: [],
        unsupportedSessionIds: [],
      },
    };

    act(() =>
      onMessage?.({
        type: 'personal_usage_report',
        requestId: second.requestId,
        report: { ...baseReport, period: '30d' },
      }),
    );
    act(() =>
      onMessage?.({
        type: 'personal_usage_report',
        requestId: first.requestId,
        report: { ...baseReport, period: '7d' },
      }),
    );

    expect(sent).toHaveLength(1);
    expect(result.current.personalUsageStatus).toBe('ready');
    expect(result.current.personalUsageReport?.period).toBe('30d');
  });

  it('correlates a stored-session drill-down and exposes the existing trace report', () => {
    let onMessage: ((msg: TServerMessage) => void) | null = null;
    const wire: import('@robota-sdk/agent-transport').TClientMessage[] = [];
    const makeClient: TMakeSessionClient = (callbacks) => {
      onMessage = callbacks.onMessage;
      return {
        connect: () => {},
        disconnect: () => {},
        send: (message) => wire.push(message),
      };
    };
    const { result } = renderHook(() => useSessionClient(makeClient));

    act(() => result.current.requestStoredSessionUsage('session-1'));
    const request = wire[0];
    if (request?.type !== 'get-stored-session-usage-report') {
      throw new Error('expected a stored-session usage request');
    }
    act(() =>
      onMessage?.({
        type: 'stored_session_usage_report',
        requestId: request.requestId,
        sessionId: 'session-1',
        report: {
          sessionId: 'session-1',
          totalTokens: 25,
          promptTokens: 20,
          completionTokens: 5,
          cost: { status: 'billed', amountMicroUsd: 10000 },
          bySource: [],
          timeline: [],
        },
      }),
    );

    expect(result.current.storedSessionUsageStatus).toBe('ready');
    expect(result.current.storedSessionUsageReport?.totalTokens).toBe(25);
  });
});
