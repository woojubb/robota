/**
 * Regression tests: a malformed server frame must not throw inside
 * the WebSocket onmessage handler (which would freeze the UI) — it is surfaced as
 * a protocol_error via the normal callback path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createWsSessionClient } from '../ws-session-client';
import type { TServerMessage } from '../ws-session-client';

interface IFakeSocket {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send: (data: string) => void;
  close: () => void;
}

let lastSocket: IFakeSocket | null = null;
const sockets: FakeWebSocket[] = [];

class FakeWebSocket {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor(readonly url: string) {
    lastSocket = this as unknown as IFakeSocket;
    sockets.push(this);
  }
}

describe('createWsSessionClient', () => {
  beforeEach(() => {
    lastSocket = null;
    sockets.length = 0;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  });
  afterEach(() => {
    delete (globalThis as unknown as { WebSocket?: unknown }).WebSocket;
  });

  it('surfaces a malformed frame as protocol_error instead of throwing', () => {
    const messages: TServerMessage[] = [];
    const client = createWsSessionClient('ws://localhost:7070', {
      onMessage: (m) => messages.push(m),
      onStatusChange: () => {},
    });
    client.connect();
    expect(lastSocket).not.toBeNull();

    // A non-JSON frame must not throw.
    expect(() => lastSocket!.onmessage?.({ data: 'not json {{' })).not.toThrow();
    expect(messages).toEqual([
      { type: 'protocol_error', message: 'Malformed message from server (Invalid JSON)' },
    ]);
  });

  it('passes a well-formed frame through to onMessage', () => {
    const messages: TServerMessage[] = [];
    const client = createWsSessionClient('ws://localhost:7070', {
      onMessage: (m) => messages.push(m),
      onStatusChange: () => {},
    });
    client.connect();
    lastSocket!.onmessage?.({ data: JSON.stringify({ type: 'thinking', isThinking: true }) });
    expect(messages).toEqual([{ type: 'thinking', isThinking: true }]);
  });

  it.each([
    {
      type: 'plan_event',
      event: {
        type: 'plan_created',
        plan: {
          id: 'plan-1',
          objective: 'verify delivery',
          steps: [],
          phase: 'planning',
          createdAt: '2026-08-15T00:00:00.000Z',
        },
      },
    },
    { type: 'context_file_refreshed', event: { filePath: '/repo/AGENTS.md' } },
    {
      type: 'branch_event',
      event: { kind: 'branch_switched', checkpointId: 'turn-0002', branchId: 'branch-2' },
    },
  ] satisfies TServerMessage[])('accepts the $type event frame unchanged', (frame) => {
    const messages: TServerMessage[] = [];
    const client = createWsSessionClient('ws://localhost:7070', {
      onMessage: (message) => messages.push(message),
      onStatusChange: () => {},
    });
    client.connect();

    lastSocket!.onmessage?.({ data: JSON.stringify(frame) });

    expect(messages).toEqual([frame]);
  });

  it('schedules a reconnect after an unintentional close', () => {
    vi.useFakeTimers();
    try {
      const client = createWsSessionClient('ws://localhost:7070', {
        onMessage: () => {},
        onStatusChange: () => {},
      });
      client.connect();
      const first = lastSocket;
      expect(first).not.toBeNull();
      // Server drops the connection unexpectedly.
      first!.onclose?.({});
      // A new socket is created after the reconnect delay.
      vi.advanceTimersByTime(2000);
      expect(lastSocket).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reconnect after an intentional disconnect', () => {
    vi.useFakeTimers();
    try {
      const client = createWsSessionClient('ws://localhost:7070', {
        onMessage: () => {},
        onStatusChange: () => {},
      });
      client.connect();
      const first = lastSocket;
      client.disconnect();
      first!.onclose?.({});
      vi.advanceTimersByTime(5000);
      expect(lastSocket).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });
  it('says the connection is lost for good once the retries run out, and not before', () => {
    vi.useFakeTimers();
    try {
      const onGiveUp = vi.fn();
      const client = createWsSessionClient('ws://localhost:7070', {
        onMessage: () => {},
        onStatusChange: () => {},
        onGiveUp,
      });
      client.connect();
      // The server is gone: the first socket closes, and every retry is refused.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        lastSocket!.onclose?.({});
        expect(onGiveUp).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2000);
      }
      lastSocket!.onclose?.({});
      expect(onGiveUp).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps trying the same hosted URL after the local retry window and gives up within its budget', () => {
    vi.useFakeTimers();
    try {
      const onGiveUp = vi.fn();
      const url = 'wss://service.example.test/account/ws?token=fixture';
      const client = createWsSessionClient(
        url,
        { onMessage: () => {}, onStatusChange: () => {}, onGiveUp },
        { hosted: true },
      );
      client.connect();
      for (let attempt = 0; attempt < 30; attempt += 1) {
        lastSocket!.onclose?.({ code: 1006 });
        expect(onGiveUp).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2000);
      }
      lastSocket!.onclose?.({ code: 1006 });
      expect(onGiveUp).toHaveBeenCalledTimes(1);
      expect(sockets).toHaveLength(31);
      expect(sockets.every((socket) => socket.url === url)).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(sockets).toHaveLength(31);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a hosted policy refusal or reuse a closed socket', () => {
    vi.useFakeTimers();
    try {
      const onGiveUp = vi.fn();
      const onMessage = vi.fn();
      const client = createWsSessionClient(
        'wss://service.example.test/ws?token=fixture',
        { onMessage, onStatusChange: () => {}, onGiveUp },
        { hosted: true },
      );
      client.connect();
      lastSocket!.onclose?.({ code: 1008 });
      lastSocket!.onmessage?.({ data: '{"type":"thinking","isThinking":true}' });
      vi.advanceTimersByTime(8000);
      expect(onGiveUp).toHaveBeenCalledTimes(1);
      expect(onMessage).not.toHaveBeenCalled();
      expect(sockets).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not report a lost connection after an intentional disconnect', () => {
    const onGiveUp = vi.fn();
    const client = createWsSessionClient('ws://localhost:7070', {
      onMessage: () => {},
      onStatusChange: () => {},
      onGiveUp,
    });
    client.connect();
    const socket = lastSocket;
    client.disconnect();
    socket!.onclose?.({});
    expect(onGiveUp).not.toHaveBeenCalled();
  });
});
