// @vitest-environment jsdom
/**
 * The GUI reducer keeps the host's session list beside the conversation: it asks for it on
 * connect and whenever it may have changed, keeps only the latest answer, starts and switches
 * sessions through their wire messages, and re-reads everything the session shows after a switch.
 */

import { renderHook } from '../../testing/product-provider.js';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { rememberSessionForRestore } from '../use-session-directory.js';
import { useSessionClient, useWsSession } from '../useSessionClient.js';

import type { TMakeSessionClient } from '../useSessionClient.js';
import type { TClientMessage, TServerMessage } from '@robota-sdk/agent-transport';

afterEach(() => window.sessionStorage.clear());

function setup(options?: Parameters<typeof useSessionClient>[1]): {
  result: { current: ReturnType<typeof useSessionClient> };
  deliver: (msg: TServerMessage) => void;
  connect: () => void;
  drop: () => void;
  wire: TClientMessage[];
} {
  let onMessage: ((msg: TServerMessage) => void) | null = null;
  let onStatusChange: ((status: 'connected' | 'disconnected') => void) | null = null;
  const wire: TClientMessage[] = [];
  const makeClient: TMakeSessionClient = (callbacks) => {
    onMessage = callbacks.onMessage;
    onStatusChange = callbacks.onStatusChange;
    return { connect: () => {}, disconnect: () => {}, send: (message) => wire.push(message) };
  };
  const { result } = renderHook(() => useSessionClient(makeClient, options));
  return {
    result,
    wire,
    deliver: (msg) => act(() => onMessage?.(msg)),
    connect: () => act(() => onStatusChange?.('connected')),
    drop: () => act(() => onStatusChange?.('disconnected')),
  };
}

function lastListRequest(wire: readonly TClientMessage[]): string {
  const request = wire.filter((m) => m.type === 'list-sessions').at(-1);
  if (request?.type !== 'list-sessions') throw new Error('expected a list-sessions request');
  return request.requestId;
}

/** The request id of the `index`th session change (switch or new) sent on the wire. */
function changeRequestId(wire: readonly TClientMessage[], index: number): string {
  const change = wire.filter((m) => m.type === 'switch-session' || m.type === 'new-session')[index];
  if (change?.type !== 'switch-session' && change?.type !== 'new-session') {
    throw new Error('expected a session change');
  }
  if (change.requestId === undefined) throw new Error('the session change carries no request id');
  return change.requestId;
}

function acknowledgedChange(wire: readonly TClientMessage[], sessionId: string): TServerMessage {
  return { type: 'session_change_succeeded', requestId: changeRequestId(wire, 0), sessionId };
}

const listing = (currentSessionId: string) => ({
  currentSessionId,
  sessions: [
    {
      id: 'a',
      cwd: '/w',
      updatedAt: '2026-09-26T00:00:00.000Z',
      messageCount: 2,
      preview: 'first',
    },
    {
      id: 'b',
      cwd: '/w',
      updatedAt: '2026-09-25T00:00:00.000Z',
      messageCount: 4,
      preview: 'second',
    },
  ],
  unreadableSessionIds: ['broken'],
});

function sessionStatus(sessionId: string, sessionName?: string): TServerMessage {
  return {
    type: 'session_status',
    status: {
      sessionId,
      ...(sessionName !== undefined && { sessionName }),
      model: 'fixture',
      permissionMode: 'acceptEdits',
      effort: 'auto',
      context: { usedPercentage: 0, usedTokens: 0, maxTokens: 100, remainingPercentage: 100 },
      goal: null,
      capabilities: { modelRequests: true, requestOptions: true, replyStreaming: true, compaction: true, reconfiguration: true, parkedApprovals: true, continuation: 'history' },
    },
  };
}

function liveListing(currentSessionId: string) {
  const { sessions, ...rest } = listing(currentSessionId);
  return { ...rest, sessions: sessions.map((row) => ({ ...row, live: row.id === currentSessionId, clients: 0 })) };
}

describe('hosted chat confirmation', () => {
  it('confirms reused empty chats without a switch event and still hydrates the transcript', async () => {
    const { result, wire, connect, deliver } = setup({ hosted: true });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.openingChat).toBe(false);
    expect(result.current.transcriptReady).toBe(false);
    deliver({ type: 'messages', messages: [] });
    expect(result.current.transcriptReady).toBe(true);

    act(() => result.current.newSession());
    expect(result.current.openingChat).toBe(true);
    const requestId = changeRequestId(wire, 0);
    expect(wire).toContainEqual({ type: 'new-session', requestId, acknowledge: true });
    deliver({ type: 'session_change_succeeded', requestId: 'unrelated-request', sessionId: 'a' });
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(false);
    deliver(acknowledgedChange(wire, 'a'));
    expect(result.current.sessionReady).toBe(false);
    expect(result.current.openingChat).toBe(true);
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.openingChat).toBe(false);
    expect(result.current.transcriptReady).toBe(false);
    deliver({ type: 'messages', messages: [] });
    expect(result.current.transcriptReady).toBe(true);

    let selected!: Promise<string>;
    act(() => {
      selected = result.current.selectSession();
    });
    deliver({ type: 'session_change_succeeded', requestId: changeRequestId(wire, 1), sessionId: 'a' });
    await expect(selected).resolves.toBe('a');
    expect(result.current.sessionReady).toBe(false);
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(true);
  });

  it('does not accept a delete-induced switch as the destination of a new chat', async () => {
    const { result, wire, connect, deliver } = setup({ hosted: true });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a'));

    act(() => {
      result.current.deleteSession('a');
      result.current.newSession();
      result.current.switchSession('b');
    });
    await expect(result.current.selectSession()).rejects.toThrow('Another session change');
    const deletion = wire.find((frame) => frame.type === 'delete-session');
    if (deletion === undefined) throw new Error('Expected the current deletion on the socket');
    expect(wire.some((frame) => frame.type === 'new-session' || frame.type === 'switch-session')).toBe(
      false,
    );

    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    deliver(sessionStatus('b'));
    deliver({ type: 'session_deleted', requestId: 'unrelated-delete', sessionId: 'a' });
    deliver({ type: 'session_deleted', requestId: deletion.requestId, sessionId: 'b' });
    deliver({
      type: 'session_delete_failed', requestId: 'unrelated-delete', code: 'failed', message: 'Unrelated',
    });
    expect(result.current.sessionReady).toBe(false);
    await expect(result.current.selectSession()).rejects.toThrow('Another session change');

    deliver({ type: 'session_deleted', requestId: deletion.requestId, sessionId: 'a' });
    deliver(sessionStatus('b'));
    expect(result.current.sessionReady).toBe(false);
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('b') });
    await expect(result.current.selectSession()).rejects.toThrow('Another session change');
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(false);
    deliver(sessionStatus('b'));
    expect(result.current.sessionReady).toBe(true);

    let selection!: Promise<string>;
    act(() => {
      selection = result.current.selectSession();
    });
    deliver({ type: 'session_switched', event: { sessionId: 'new-chat' } });
    deliver(acknowledgedChange(wire, 'new-chat'));
    await expect(selection).resolves.toBe('new-chat');
    expect(wire.filter((frame) => frame.type === 'new-session')).toHaveLength(1);
  });

  it.each([false, true])('rechecks the exact current chat after a refused deletion (moved: %s)', (moved) => {
    const { result, wire, connect, deliver } = setup({ hosted: true });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a'));
    act(() => result.current.deleteSession('a'));
    const deletion = wire.find((frame) => frame.type === 'delete-session');
    if (deletion === undefined) throw new Error('Expected the current deletion on the socket');
    if (moved) deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    deliver({
      type: 'session_delete_failed', requestId: deletion.requestId, code: 'failed', message: 'Could not delete',
    });

    const current = moved ? 'b' : 'a';
    deliver(sessionStatus(current));
    expect(result.current.sessionReady).toBe(false);
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing(current) });
    deliver(sessionStatus(current));
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.sessionStatus?.sessionId).toBe(current);
    expect(result.current.sessionNotices).toContainEqual(expect.objectContaining({ message: 'Could not delete' }));
  });

  it('keeps only authenticated welcome driver metadata before chat confirmation', () => {
    const { result, connect, deliver } = setup({ hosted: true });
    connect();
    deliver({
      type: 'messages',
      driverId: 'owner',
      messages: [{ id: 'old', role: 'user', content: 'Primary chat', timestamp: new Date(), state: 'complete' }],
    });
    expect(result.current.ownDriverId).toBe('owner');
    expect(result.current.sessionReady).toBe(false);
    expect(result.current.messages).toEqual([]);
  });

  it('keeps sends gated through stale status on a sidebar switch and clears the old title', () => {
    const { result, wire, connect, deliver } = setup({ hosted: true });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a', 'Renamed chat A'));
    expect(result.current.sessionName).toBe('Renamed chat A');
    deliver(sessionStatus('a'));
    expect(result.current.sessionName).toBe('Renamed chat A');

    act(() => result.current.switchSession('b'));
    deliver(sessionStatus('a', 'Renamed chat A'));
    expect(result.current.sessionReady).toBe(false);
    act(() => result.current.send({ type: 'submit', sessionId: 'a', prompt: 'Do not send' }));
    expect(wire.some((frame) => frame.type === 'submit')).toBe(false);

    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    deliver(sessionStatus('a', 'Renamed chat A'));
    expect(result.current.sessionReady).toBe(false);
    deliver(acknowledgedChange(wire, 'other-chat'));
    deliver(sessionStatus('b'));
    expect(result.current.sessionReady).toBe(false);
    deliver(acknowledgedChange(wire, 'b'));
    deliver(sessionStatus('b'));
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.sessionName).toBeNull();
    expect(result.current.sessionStatus?.sessionId).toBe('b');
  });

  it('requires a matching refusal and a fresh listing/status after a hosted new-chat request fails', () => {
    const { result, wire, connect, deliver } = setup({ hosted: true });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a'));
    act(() => result.current.newSession());
    deliver({ type: 'session_change_failed', code: 'prompt_pending', message: 'Busy', requestId: 'other-request' });
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(false);
    expect(result.current.openingChat).toBe(true);

    deliver({ type: 'session_change_failed', code: 'prompt_pending', message: 'Busy', requestId: changeRequestId(wire, 0) });
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(false);
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.openingChat).toBe(false);
  });

  it('restores Stop and replaces an interrupted transcript after newer live work settles', () => {
    const { result, wire, connect, drop, deliver } = setup({ hosted: true });
    const bind = () => {
      connect();
      deliver({ type: 'surface_role', role: 'drive' });
      deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
      deliver(sessionStatus('a'));
    };
    const snapshot = (...lines: ReadonlyArray<readonly ['user' | 'assistant', string]>): void => {
      deliver({
        type: 'messages',
        messages: lines.map(([role, content], index) => ({
          id: `message-${index}`, role, content, timestamp: new Date(), state: 'complete',
        })),
      });
    };
    const done: TServerMessage = {
      type: 'complete',
      result: {
        response: 'OK',
        toolSummaries: [],
        contextState: { usedPercentage: 0, usedTokens: 0, maxTokens: 100, remainingPercentage: 100 },
      },
    };
    const content = () => result.current.messages.flatMap((entry) => 'content' in entry ? [entry.content] : []);
    const reads = () => wire.filter((frame) => frame.type === 'get-messages').length;
    const executionReads = () => wire.filter((frame) => frame.type === 'get-executing').length;
    bind();
    deliver({ type: 'executing', executing: false });
    snapshot();
    deliver({ type: 'user_message', content: 'Original question' });
    deliver({ type: 'text_delta', delta: 'Full prefix ' });
    drop();
    const beforeReconnect = executionReads();
    bind();
    expect(executionReads()).toBe(beforeReconnect + 1);
    deliver({ type: 'executing', executing: true });
    expect(result.current.isThinking).toBe(true);
    snapshot(['user', 'Original question']);
    deliver({ type: 'text_delta', delta: 'and suffix' });
    const before = reads();
    deliver(done);
    expect(reads()).toBe(before + 1);

    deliver({ type: 'user_message', content: 'New question' });
    deliver({ type: 'text_delta', delta: 'New reply' });
    snapshot(['user', 'Original question'], ['assistant', 'Full prefix and suffix']);
    expect(content()).toContain('New question');
    expect(result.current.streamingText).toBe('New reply');
    deliver(done);
    expect(reads()).toBe(before + 2);
    snapshot(['user', 'Original question'], ['assistant', 'Full prefix and suffix'], ['user', 'New question'], ['assistant', 'New reply']);
    expect(content()).toEqual(['Original question', 'Full prefix and suffix', 'New question', 'New reply']);
  });

  it('replaces a refused socket on manual retry and uses the original authenticated URL', () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      onclose?: (event: { code: number }) => void;
      close = vi.fn();
      constructor(readonly url: string) { sockets.push(this); }
    }
    vi.stubGlobal('WebSocket', FakeSocket);
    try {
      const url = 'wss://service.example.test/assistant/ws?token=fixture';
      const { result, unmount } = renderHook(() => useWsSession(url, { hosted: true }));
      expect(sockets).toHaveLength(1);
      act(() => sockets[0]?.onclose?.({ code: 1008 }));
      expect(result.current.connectionLost).toBe(true);
      act(() => result.current.retryConnection());
      expect(result.current.connectionLost).toBe(false);
      expect(result.current.sessionReady).toBe(false);
      expect(sockets.map((socket) => socket.url)).toEqual([url, url]);
      unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ignores the primary chat while restoring the original chat before allowing new actions', () => {
    const { result, wire, connect, drop, deliver } = setup({ hosted: true });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('b') });
    deliver(sessionStatus('b'));
    deliver({ type: 'user_message', content: 'History in the original chat' });
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.sessionStatus?.sessionId).toBe('b');

    drop();
    connect();
    wire.length = 0;
    act(() => {
      result.current.send({ type: 'submit', prompt: 'Do not replay' });
      result.current.sendCommandSilently('mode', 'plan');
    });
    expect(wire).toEqual([]);
    deliver({ type: 'surface_role', role: 'drive' });
    act(() => result.current.requestSessions());
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire).toContainEqual({ type: 'switch-session', sessionId: 'b', requestId: expect.any(String), acknowledge: true });
    deliver(sessionStatus('a'));
    deliver({ type: 'user_message', content: 'Different chat' });
    expect(result.current.sessionReady).toBe(false);
    expect(result.current.openingChat).toBe(false);
    expect(result.current.sessionStatus?.sessionId).toBe('b');
    expect(result.current.messages).toEqual([expect.objectContaining({ content: 'History in the original chat' })]);
    expect(wire.some((message) => message.type === 'get-messages')).toBe(false);

    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    expect(result.current.sessionReady).toBe(false);
    deliver(acknowledgedChange(wire, 'b'));
    deliver(sessionStatus('b'));
    expect(result.current.sessionReady).toBe(true);
    expect(wire).toContainEqual({ type: 'get-messages' });
    act(() => result.current.send({ type: 'submit', prompt: 'Use the recovered chat', sessionId: 'b' }));
    expect(wire.filter((message) => message.type === 'submit')).toEqual([
      { type: 'submit', prompt: 'Use the recovered chat', sessionId: 'b' },
    ]);
  });

  it('holds a new hosted side connection until its explicitly selected chat answers', async () => {
    const { result, wire, connect, deliver } = setup({ hosted: true, restoreSession: false });
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(false);
    let selected!: Promise<string>;
    act(() => { selected = result.current.selectSession('b'); });
    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    deliver(acknowledgedChange(wire, 'b'));
    await expect(selected).resolves.toBe('b');
    deliver(sessionStatus('a'));
    expect(result.current.sessionReady).toBe(false);
    expect(result.current.sessionStatus).toBeNull();
    deliver(sessionStatus('b'));
    expect(result.current.sessionReady).toBe(true);
    expect(result.current.sessionStatus?.sessionId).toBe('b');
  });

  it('offers recovery after a missing hosted chat rather than making the default chat writable', () => {
    vi.useFakeTimers();
    try {
      const { result, wire, connect, drop, deliver } = setup({ hosted: true });
      rememberSessionForRestore('test-product', 'previous-page-chat');
      connect();
      deliver({ type: 'surface_role', role: 'drive' });
      deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('missing-chat') });
      deliver(sessionStatus('missing-chat'));
      expect(result.current.sessionReady).toBe(true);

      drop();
      connect();
      deliver({ type: 'surface_role', role: 'drive' });
      deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
      deliver(sessionStatus('a'));
      act(() => {
        vi.advanceTimersByTime(15_000);
      });
      expect(result.current.connectionLost).toBe(true);
      expect(result.current.sessionReady).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('connection-owned session selection', () => {
  it('leaves the main restore key alone and waits for the switch event, not a different listing', async () => {
    const { result, wire, connect, deliver } = setup({ restoreSession: false });
    rememberSessionForRestore('test-product', 'saved-main');
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('primary') });
    expect(result.current.boundSessionId).toBe('primary');
    expect(wire.some((message) => message.type === 'switch-session')).toBe(false);

    const resolution = vi.fn();
    let opened!: Promise<string>;
    act(() => {
      opened = result.current.selectSession();
      void opened.then(resolution);
      result.current.requestSessions();
    });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('other') });
    await Promise.resolve();
    expect(resolution).not.toHaveBeenCalled();

    deliver({ type: 'session_switched', event: { sessionId: 'created-side' } });
    await expect(opened).resolves.toBe('created-side');
    expect(result.current.isBoundToSession('created-side')).toBe(true);
    expect(window.sessionStorage.getItem('test-product.restoreSessionId')).toBe('saved-main');
  });

  it('loses its confirmation on disconnect and does not resolve a refused or mismatched switch', async () => {
    const { result, wire, connect, deliver, drop } = setup({ restoreSession: false });
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('primary') });
    let opened!: Promise<string>;
    act(() => {
      opened = result.current.selectSession('saved-side');
    });
    const closed = expect(opened).rejects.toThrow(/connection closed/iu);
    drop();
    await closed;
    expect(result.current.isBoundToSession('primary')).toBe(false);

    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('primary') });
    act(() => {
      opened = result.current.selectSession('saved-side');
    });
    const refused = expect(opened).rejects.toThrow(/pending prompt/iu);
    deliver({
      type: 'session_change_failed',
      requestId: changeRequestId(wire, 1),
      code: 'prompt_pending',
      message: 'Answer the pending prompt.',
    });
    await refused;

    act(() => {
      opened = result.current.selectSession('saved-side');
    });
    const mismatched = expect(opened).rejects.toThrow(/different session/iu);
    deliver({ type: 'session_switched', event: { sessionId: 'wrong' } });
    await mismatched;
    expect(result.current.isBoundToSession('saved-side')).toBe(false);
  });
});

describe('session list, start and switch in the GUI reducer', () => {
  it('recovers an unanswered prompt on a driver reconnect without a session directory', () => {
    const { result, wire, connect, drop, deliver } = setup();
    const noDirectory = () => deliver({
      type: 'sessions_error',
      requestId: lastListRequest(wire),
      code: 'not_available',
      message: 'This host serves one conversation.',
    });
    const question: TServerMessage = {
      type: 'ask_request',
      event: { id: 'ask', request: { id: 'time', title: 'What time?' } },
    };
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    noDirectory();
    deliver(question);
    expect(result.current.pendingPrompts).toHaveLength(1);
    drop();
    wire.length = 0;
    connect();
    expect(wire).not.toContainEqual({ type: 'get-prompts' });
    deliver({ type: 'surface_role', role: 'drive' });
    noDirectory();
    expect(wire.filter((m) => m.type === 'get-prompts')).toHaveLength(1);
    deliver(question);
    deliver(question);
    expect(result.current.pendingPrompts).toHaveLength(1);
    expect(wire.some((m) => m.type === 'ask-response')).toBe(false);
    drop();
    wire.length = 0;
    connect();
    deliver({ type: 'surface_role', role: 'observe' });
    noDirectory();
    expect(wire).not.toContainEqual({ type: 'get-prompts' });
    expect(result.current.pendingPrompts).toHaveLength(0);
  });

  it('reads open questions on driver admission and each confirmed switch only', () => {
    const { result, wire, connect, drop, deliver } = setup();
    const reads = () => wire.filter((m) => m.type === 'get-prompts');
    const waiting = {
      ...listing('a'),
      sessions: listing('a').sessions.map((row) => ({
        ...row, live: true, activity: row.id === 'b' ? 'needs-input' as const : 'idle' as const,
      })),
    };
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    expect(reads()).toHaveLength(1);
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: waiting });
    act(() => result.current.switchSession('b'));
    expect(reads()).toHaveLength(1);
    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    expect(reads()).toHaveLength(2);
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: {
      ...waiting, currentSessionId: 'b',
    } });
    expect(reads()).toHaveLength(2);
    const frame: TServerMessage = {
      type: 'ask_request',
      event: { id: 'qa', request: { id: 'time', title: 'What time?' } },
    };
    deliver(frame);
    deliver(frame);
    expect(result.current.pendingPrompts).toHaveLength(1);
    expect(wire.some((m) => m.type === 'ask-response')).toBe(false);
    drop();
    expect(result.current.pendingPrompts).toHaveLength(0);
    connect();
    deliver({ type: 'surface_role', role: 'observe' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: {
      ...waiting, currentSessionId: 'b',
    } });
    expect(reads()).toHaveLength(2);
  });

  it('does not carry a pending question across a reconnect before the new listing arrives', () => {
    const { result, wire, connect, drop, deliver } = setup();
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    const current = listing('a');
    const sessions = current.sessions.map((entry) => ({
      ...entry, live: true, activity: 'needs-input' as const,
    }));
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: { ...current, sessions } });
    expect(result.current.sessionListing?.sessions[1].activity).toBe('needs-input');
    drop();
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    expect(result.current.sessionListing?.sessions[1]?.activity).toBeUndefined();
  });

  it('asks for the session list on connect, beside the commands and status', () => {
    const { wire, connect } = setup();
    connect();
    // Also asks for the queue — a reconnect to the same session gets no `session_switched`
    // to trigger that ask otherwise, so a stale `queuedPrompt` from before a drop would linger.
    expect(wire.map((m) => m.type)).toEqual([
      // The role comes first, so its reply precedes the listing the reconnect restore reads.
      'get-surface-role',
      'get-commands',
      'get-status',
      'get-pending',
      'list-sessions',
      // The Agents panel's Scheduled group also loads on connect.
      'get-background-tasks',
    ]);
  });

  it('keeps the latest listing answer and ignores a stale one', () => {
    const { result, wire, connect, deliver } = setup();
    expect(result.current.sessionListing).toBeNull();
    connect();
    const stale = lastListRequest(wire);
    act(() => result.current.requestSessions());
    const latest = lastListRequest(wire);

    deliver({ type: 'sessions', requestId: latest, listing: listing('a') });
    deliver({ type: 'sessions', requestId: stale, listing: listing('b') });

    expect(result.current.sessionListing?.currentSessionId).toBe('a');
    expect(result.current.sessionListing?.unreadableSessionIds).toEqual(['broken']);
  });

  it('records a host that cannot list sessions', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({
      type: 'sessions_error',
      requestId: lastListRequest(wire),
      code: 'not_available',
      message: 'This host does not list sessions.',
    });
    expect(result.current.sessionsError).toEqual({
      code: 'not_available',
      message: 'This host does not list sessions.',
    });
    expect(result.current.sessionListing).toBeNull();
  });

  it('sends switch-session and new-session as wire messages, not slash commands', () => {
    const { result, wire } = setup();
    act(() => result.current.switchSession('b'));
    act(() => result.current.newSession());
    expect(wire).toEqual([
      { type: 'switch-session', sessionId: 'b', requestId: expect.any(String) },
      { type: 'new-session', requestId: expect.any(String) },
    ]);
    expect(changeRequestId(wire, 0)).not.toBe(changeRequestId(wire, 1));
  });

  it('a switch clears what the old session showed and re-reads the new one', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    deliver({ type: 'user_message', content: 'old turn' });
    deliver({ type: 'tool_start', state: { toolName: 'Read', isRunning: true } as never });
    deliver({ type: 'text_delta', delta: 'streaming' });
    deliver({
      type: 'permission_request',
      event: { id: 'p1', toolName: 'Write', toolArgs: {} },
    } as TServerMessage);
    expect(result.current.pendingPrompts).toHaveLength(1);
    wire.length = 0;

    deliver({ type: 'session_switched', event: { sessionId: 'b' } });

    expect(result.current.messages).toEqual([]);
    expect(result.current.streamingText).toBe('');
    expect(result.current.activeTools).toEqual([]);
    expect(result.current.pendingPrompts).toEqual([]);
    expect(result.current.sessionListing?.currentSessionId).toBe('b');
    expect(wire.map((m) => m.type)).toEqual([
      'get-messages',
      'get-status',
      'get-commands',
      'get-execution-workspace',
      // The queued-message row is per-session state too — a switch re-reads it.
      'get-pending',
      'list-sessions',
      // Schedules are per-session state too — a switch re-reads it.
      'get-background-tasks',
    ]);
  });

  it('refreshes the list after a rename and after a turn completes', () => {
    const { wire, deliver } = setup();
    deliver({ type: 'session_renamed', event: { name: 'Renamed' } });
    expect(wire.filter((m) => m.type === 'list-sessions')).toHaveLength(1);
    deliver({ type: 'complete', result: { response: 'done' } } as TServerMessage);
    expect(wire.filter((m) => m.type === 'list-sessions')).toHaveLength(2);
  });

  it('/resume opens the session sidebar instead of the "not available" line', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    act(() => result.current.setSessionSidebarOpen(false));
    act(() => result.current.send({ type: 'command', name: 'resume' }));

    deliver({ type: 'ui_intent', event: { intent: { type: 'show-session-picker' } } });
    deliver({
      type: 'command_result',
      name: 'resume',
      message: 'Opening session picker...',
      success: true,
    });

    expect(result.current.sessionSidebarOpen).toBe(true);
    expect(result.current.messages).toEqual([]);
  });

  it('/resume on a host that cannot list sessions still says so in the conversation', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({
      type: 'sessions_error',
      requestId: lastListRequest(wire),
      code: 'not_available',
      message: 'no directory',
    });
    act(() => result.current.send({ type: 'command', name: 'resume' }));
    deliver({ type: 'ui_intent', event: { intent: { type: 'show-session-picker' } } });
    deliver({
      type: 'command_result',
      name: 'resume',
      message: 'Opening session picker...',
      success: true,
    });

    expect(result.current.messages.at(-1)).toMatchObject({
      role: 'command',
      tone: 'info',
      content: expect.stringMatching(/cannot list sessions/),
    });
    // Never the generic "not available on this surface" line.
    const content = (result.current.messages.at(-1) as { content?: string }).content ?? '';
    expect(content).not.toMatch(/not available on this surface/i);
  });

  it('a refused switch surfaces its reason as a notice', () => {
    const { result, deliver } = setup();
    act(() => result.current.switchSession('b'));
    deliver({ type: 'protocol_error', message: 'Stop the running turn first.' });
    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      kind: 'protocol-error',
      message: 'Stop the running turn first.',
    });
  });

  it('a refused switch is its own answer: it leaves a command in flight paired with its screen', () => {
    const { result, deliver } = setup();
    act(() => result.current.send({ type: 'command', name: 'agent' }));
    // A still-genuinely-unsupported intent: every intent with a real GUI screen (session picker,
    // settings, plugin manager, agent switcher) now suppresses the reply's conversation card by
    // design, so this generic in-flight-pairing test needs one that still does not.
    deliver({
      type: 'ui_intent',
      event: { intent: { type: 'show-theme-picker' } },
    } as TServerMessage);
    act(() => result.current.switchSession('b'));
    deliver({ type: 'protocol_error', message: 'Stop the running turn first.' });
    // The refusal is a toast; the agent command still awaits its own reply.
    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      message: 'Stop the running turn first.',
    });
    expect(result.current.messages).toEqual([]);
    deliver({
      type: 'command_result',
      name: 'agent',
      message: 'Opening agent switcher...',
      success: true,
    });
    expect(result.current.messages).toEqual([
      expect.objectContaining({ role: 'command', name: 'agent', tone: 'info' }),
    ]);
  });

  it("a switch drops the old session's status until the new one's arrives", () => {
    const { result, deliver } = setup();
    deliver({
      type: 'session_status',
      status: {
        sessionId: 'a',
        model: 'm',
        permissionMode: 'default',
        effort: 'auto',
        context: { usedPercentage: 1, usedTokens: 1, maxTokens: 100, remainingPercentage: 99 },
        goal: null,
      },
    } as TServerMessage);
    expect(result.current.sessionStatus).not.toBeNull();
    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    expect(result.current.sessionStatus).toBeNull();
  });

  it('does not ask to switch to the session that is already current', () => {
    const { result, deliver, connect, wire } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    act(() => result.current.switchSession('a'));
    expect(wire.some((m) => m.type === 'switch-session')).toBe(false);
  });
});

describe('a refused session change and a pool-capable host', () => {
  it('session_change_failed shows the reason and answers the change, not a command', () => {
    const { result, wire, deliver } = setup();
    act(() => result.current.send({ type: 'command', name: 'agent' }));
    // A still-genuinely-unsupported intent: every intent with a real GUI screen (session picker,
    // settings, plugin manager, agent switcher) now suppresses the reply's conversation card by
    // design, so this generic in-flight-pairing test needs one that still does not.
    deliver({
      type: 'ui_intent',
      event: { intent: { type: 'show-theme-picker' } },
    } as TServerMessage);
    act(() => result.current.switchSession('b'));
    deliver({
      type: 'session_change_failed',
      code: 'limit',
      message: 'Four sessions are live; close one first.',
      requestId: changeRequestId(wire, 0),
    });
    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      message: 'Four sessions are live; close one first.',
    });
    // The in-flight change is answered: a later protocol error belongs to the command again.
    deliver({ type: 'protocol_error', message: 'agent failed' });
    expect(result.current.messages).toEqual([
      expect.objectContaining({ role: 'command', name: 'theme', tone: 'info' }),
    ]);
  });

  it('ignores a session_change_failed answering a request it did not send', () => {
    const { result, wire, deliver } = setup();
    act(() => result.current.switchSession('b'));
    deliver({
      type: 'session_change_failed',
      code: 'limit',
      message: 'not mine',
      requestId: 'someone-else',
    });
    expect(result.current.sessionNotices).toEqual([]);
    deliver({
      type: 'session_change_failed',
      code: 'unknown_session',
      message: 'No such session.',
      requestId: changeRequestId(wire, 0),
    });
    expect(result.current.sessionNotices.map((n) => n.message)).toEqual(['No such session.']);
  });

  const liveListing = (currentSessionId: string) => ({
    ...listing(currentSessionId),
    sessions: listing(currentSessionId).sessions.map((row) => ({
      ...row,
      live: row.id === currentSessionId,
      clients: row.id === currentSessionId ? 1 : 0,
    })),
  });

  it('after a reconnect, returns to the session it switched to when the host keeps sessions live', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    act(() => result.current.switchSession('b'));
    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('b') });
    wire.length = 0;

    // The connection drops and comes back: the host puts a new connection on its primary session.
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });

    expect(wire.filter((m) => m.type === 'switch-session')).toEqual([
      { type: 'switch-session', sessionId: 'b', requestId: expect.any(String) },
    ]);
    // Only once per reconnect: a later listing does not switch again.
    act(() => result.current.requestSessions());
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire.filter((m) => m.type === 'switch-session')).toHaveLength(1);
  });

  it('after a reconnect, stays where an older host puts it: its rows do not say live', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    act(() => result.current.switchSession('b'));
    deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    wire.length = 0;

    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });

    expect(wire.some((m) => m.type === 'switch-session')).toBe(false);
  });

  it('a first connect switches nowhere', () => {
    const { wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire.some((m) => m.type === 'switch-session')).toBe(false);
  });
});

describe("remembering the session across a desktop Reconnect's reload", () => {
  const liveListing = (currentSessionId: string) => ({
    ...listing(currentSessionId),
    sessions: listing(currentSessionId).sessions.map((row) => ({
      ...row,
      live: row.id === currentSessionId,
      clients: row.id === currentSessionId ? 1 : 0,
    })),
  });
  const RESTORE_KEY = 'test-product.restoreSessionId';

  it('a remembered id switches to it once the first listing lists it, then forgets it', () => {
    rememberSessionForRestore('test-product', 'b');
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });

    expect(wire.filter((m) => m.type === 'switch-session')).toEqual([
      { type: 'switch-session', sessionId: 'b', requestId: expect.any(String) },
    ]);
    expect(window.sessionStorage.getItem(RESTORE_KEY)).toBeNull();

    // Spent on the first listing only: a later one does not switch again.
    act(() => result.current.requestSessions());
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire.filter((m) => m.type === 'switch-session')).toHaveLength(1);
  });

  it('a remembered id the listing does not include is not switched to, and is still forgotten', () => {
    rememberSessionForRestore('test-product', 'ghost');
    const { wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });

    expect(wire.some((m) => m.type === 'switch-session')).toBe(false);
    expect(window.sessionStorage.getItem(RESTORE_KEY)).toBeNull();
  });

  it('a remembered id already current is not switched to, and is still forgotten', () => {
    rememberSessionForRestore('test-product', 'a');
    const { wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });

    expect(wire.some((m) => m.type === 'switch-session')).toBe(false);
    expect(window.sessionStorage.getItem(RESTORE_KEY)).toBeNull();
  });

  it('a fresh launch with no remembered id switches nowhere', () => {
    const { wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire.some((m) => m.type === 'switch-session')).toBe(false);
  });

  it("the person's own reload returns to the session that was open", () => {
    const first = setup();
    first.connect();
    first.deliver({
      type: 'sessions',
      requestId: lastListRequest(first.wire),
      listing: liveListing('a'),
    });
    act(() => first.result.current.switchSession('b'));
    first.deliver({ type: 'session_switched', event: { sessionId: 'b' } });
    expect(window.sessionStorage.getItem(RESTORE_KEY)).toBe('b');

    // The page reloads: nothing but sessionStorage is left, and the host puts it on its primary.
    const reloaded = setup();
    reloaded.connect();
    reloaded.deliver({
      type: 'sessions',
      requestId: lastListRequest(reloaded.wire),
      listing: liveListing('a'),
    });

    expect(reloaded.wire.filter((m) => m.type === 'switch-session')).toEqual([
      { type: 'switch-session', sessionId: 'b', requestId: expect.any(String) },
    ]);
  });

  it('rememberSessionForRestore is best-effort: a storage failure does not throw', () => {
    const original = window.sessionStorage.setItem;
    window.sessionStorage.setItem = () => {
      throw new Error('storage disabled');
    };
    try {
      expect(() => rememberSessionForRestore('test-product', 'b')).not.toThrow();
    } finally {
      window.sessionStorage.setItem = original;
    }
  });
});

describe('renaming and deleting a row from the list', () => {
  it('sends rename-session on the wire and refreshes the listing once it lands', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    const before = wire.filter((m) => m.type === 'list-sessions').length;

    act(() => result.current.renameSessionInList('b', 'New name'));
    const rename = wire.filter((m) => m.type === 'rename-session').at(-1);
    if (rename?.type !== 'rename-session') throw new Error('expected a rename-session message');
    expect(rename).toEqual({
      type: 'rename-session',
      sessionId: 'b',
      name: 'New name',
      requestId: rename.requestId,
    });

    deliver({
      type: 'session_renamed_in_list',
      requestId: rename.requestId,
      sessionId: 'b',
      name: 'New name',
    });
    expect(wire.filter((m) => m.type === 'list-sessions').length).toBe(before + 1);
  });

  it('raises a notice when a rename is refused', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    act(() => result.current.renameSessionInList('nope', 'x'));
    const rename = wire.filter((m) => m.type === 'rename-session').at(-1);
    if (rename?.type !== 'rename-session') throw new Error('expected a rename-session message');

    deliver({
      type: 'session_rename_failed',
      requestId: rename.requestId,
      message: 'No session nope in this workspace.',
    });
    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      message: 'No session nope in this workspace.',
    });
  });

  it('sends delete-session on the wire and refreshes the listing once it lands', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    const before = wire.filter((m) => m.type === 'list-sessions').length;

    act(() => result.current.deleteSession('b'));
    const del = wire.filter((m) => m.type === 'delete-session').at(-1);
    if (del?.type !== 'delete-session') throw new Error('expected a delete-session message');
    expect(del).toEqual({ type: 'delete-session', sessionId: 'b', requestId: del.requestId });

    deliver({ type: 'session_deleted', requestId: del.requestId, sessionId: 'b' });
    expect(wire.filter((m) => m.type === 'list-sessions').length).toBe(before + 1);
  });

  it('raises a notice with the refusal code’s reason when a delete is refused', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: listing('a') });
    act(() => result.current.deleteSession('b'));
    const del = wire.filter((m) => m.type === 'delete-session').at(-1);
    if (del?.type !== 'delete-session') throw new Error('expected a delete-session message');

    deliver({
      type: 'session_delete_failed',
      requestId: del.requestId,
      code: 'live_elsewhere',
      message: 'Another client is on this session.',
    });
    expect(result.current.sessionNotices.at(-1)).toMatchObject({
      message: 'Another client is on this session.',
    });
  });
});

describe('the client follows the host role', () => {
  const RESTORE_KEY = 'test-product.restoreSessionId';
  const liveListing = (currentSessionId: string) => ({
    ...listing(currentSessionId),
    sessions: listing(currentSessionId).sessions.map((row) => ({
      ...row,
      live: row.id === currentSessionId,
      clients: row.id === currentSessionId ? 1 : 0,
    })),
  });
  const mutations: readonly TClientMessage[] = [
    { type: 'submit', prompt: 'x' },
    { type: 'command', name: 'model' },
    { type: 'switch-session', sessionId: 'b' },
    { type: 'new-session' },
    { type: 'delete-session', sessionId: 'b', requestId: 'r1' },
    { type: 'rename-session', sessionId: 'b', name: 'n', requestId: 'r2' },
    { type: 'update-settings', patch: {} } as never,
    { type: 'cancel-background-task', taskId: 't1' },
  ];

  function observing() {
    const harness = setup();
    harness.connect();
    harness.deliver({ type: 'surface_role', role: 'observe' });
    harness.wire.length = 0;
    return harness;
  }

  it('sends get-surface-role first on connect and holds the answer as state.role', () => {
    const { result, wire, connect, deliver } = setup();
    expect(result.current.role).toBeNull();
    connect();
    expect(wire[0]).toEqual({ type: 'get-surface-role' });
    deliver({ type: 'surface_role', role: 'observe' });
    expect(result.current.role).toBe('observe');
  });

  it('an observer sends no mutation over the client but still reads', () => {
    const { result, wire } = observing();
    expect(result.current.role).toBe('observe');
    act(() => {
      for (const msg of mutations) result.current.send(msg);
      result.current.switchSession('b');
      result.current.newSession();
      result.current.deleteSession('b');
      result.current.renameSessionInList('b', 'n');
      result.current.answerPermission('p1', 'allow' as never);
      result.current.answerAsk('a1', { cancelled: true } as never);
      result.current.sendCommandSilently('model');
    });
    expect(wire).toEqual([]);

    act(() => {
      result.current.send({ type: 'get-status' });
      result.current.requestSessions();
    });
    expect(wire.map((m) => m.type)).toEqual(['get-status', 'list-sessions']);
  });

  it("an observer keeps the surface's own answers and starts no wait for a refused frame", () => {
    const { result, wire } = observing();
    act(() => {
      result.current.send({ type: 'command', name: 'help' });
      result.current.send({ type: 'send-background-task', taskId: 't1', input: { prompt: 'x' } });
    });
    expect(result.current.helpOpen).toBe(true);
    expect(result.current.executionDetailInput).toBeUndefined();
    expect(wire).toEqual([]);
  });

  it('a driver sends every one of these mutations', () => {
    const { result, wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    wire.length = 0;
    act(() => {
      for (const msg of mutations) result.current.send(msg);
    });
    expect(wire.map((m) => m.type)).toEqual(mutations.map((m) => m.type));
  });

  it('app view requests reject at once while observing', async () => {
    const { result } = observing();
    await expect(result.current.readAppView('v1')).rejects.toThrow('This session is read-only.');
    await expect(result.current.callAppTool('v1', 'tool', {})).rejects.toThrow(
      'This session is read-only.',
    );
  });

  it('the reconnect restore sends no switch-session while observing', () => {
    rememberSessionForRestore('test-product', 'b');
    const { wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'surface_role', role: 'observe' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire.filter((m) => m.type === 'switch-session')).toEqual([]);
    expect(window.sessionStorage.getItem(RESTORE_KEY)).toBeNull();
  });

  it('the reconnect restore still switches while driving', () => {
    rememberSessionForRestore('test-product', 'b');
    const { wire, connect, deliver } = setup();
    connect();
    deliver({ type: 'surface_role', role: 'drive' });
    deliver({ type: 'sessions', requestId: lastListRequest(wire), listing: liveListing('a') });
    expect(wire.filter((m) => m.type === 'switch-session')).toHaveLength(1);
  });

  it('the role resets to null after the connection drops', () => {
    const { result, drop } = observing();
    drop();
    expect(result.current.role).toBeNull();
  });
});
