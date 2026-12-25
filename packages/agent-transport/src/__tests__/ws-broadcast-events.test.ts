/**
 * `session_renamed`, `history_cleared` and `session_switched` are BROADCAST session events: two
 * surfaces with different driver ids, attached to one session, both receive each of them. Unlike
 * `ui_intent` (requester-routed), they are never filtered by driver id; a surface that missed one
 * would keep showing the old title or transcript.
 */

import { describe, expect, it, vi } from 'vitest';

import { createOutboundDelivery } from '../outbound-delivery.js';
import { createSessionMessageHandler } from '../session-message-handler.js';

import type { TServerMessage } from '../wire-messages.js';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';

type TEmittingSession = IInteractiveSession & {
  _emit: (event: string, ...args: unknown[]) => void;
};

function createMockSession(): TEmittingSession {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    // Required. This double feeds `subscribeSessionEvents`, which calls it on every
    // turn-authored event — omitting it throws the moment a case emits one.
    getActiveDriverId: () => null,
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    }),
    off: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(handler);
    }),
    _emit: (event: string, ...args: unknown[]) => {
      listeners.get(event)?.forEach((h) => h(...args));
    },
  } as unknown as TEmittingSession;
}

/** Two real WS handlers (surfaces) over ONE session — the co-driving topology. */
function setupTwoSurfaces(): {
  session: TEmittingSession;
  sentA: TServerMessage[];
  sentB: TServerMessage[];
} {
  const session = createMockSession();
  const sentA: TServerMessage[] = [];
  const sentB: TServerMessage[] = [];
  createSessionMessageHandler({
    session,
    deliver: createOutboundDelivery((m) => sentA.push(m), vi.fn()),
    driverId: 'device-A',
  });
  createSessionMessageHandler({
    session,
    deliver: createOutboundDelivery((m) => sentB.push(m), vi.fn()),
    driverId: 'device-B',
  });
  return { session, sentA, sentB };
}

describe('session_renamed / history_cleared / session_switched broadcast to EVERY surface', () => {
  it('session_renamed reaches both attached surfaces (titles update everywhere)', () => {
    const { session, sentA, sentB } = setupTwoSurfaces();

    session._emit('session_renamed', { name: 'Renamed Everywhere' });

    const expected = { type: 'session_renamed', event: { name: 'Renamed Everywhere' } };
    expect(sentA).toEqual([expected]);
    expect(sentB).toEqual([expected]);
  });

  it('history_cleared reaches both attached surfaces (transcripts refresh everywhere)', () => {
    const { session, sentA, sentB } = setupTwoSurfaces();

    session._emit('history_cleared');

    expect(sentA).toEqual([{ type: 'history_cleared' }]);
    expect(sentB).toEqual([{ type: 'history_cleared' }]);
  });

  it('session_switched reaches both attached surfaces (each re-reads the new session)', () => {
    const { session, sentA, sentB } = setupTwoSurfaces();

    session._emit('session_switched', { sessionId: 'session-2' });

    const expected = { type: 'session_switched', event: { sessionId: 'session-2' } };
    expect(sentA).toEqual([expected]);
    expect(sentB).toEqual([expected]);
  });
});
