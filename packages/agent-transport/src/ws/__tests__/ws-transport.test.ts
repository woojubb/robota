import { runTransportLifecycleConformance } from '@robota-sdk/agent-interface/transport/testing';
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import { describe, it, expect, expectTypeOf, vi } from 'vitest';
import { DEFAULT_MAX_PENDING_BYTES } from '../../index';
import { createWsTransport } from '../ws-transport.js';
import type { ITransportAdapter } from '@robota-sdk/agent-interface/transport';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';
import type { IProtocolSession } from '../../index';

function createMockSession(): IInteractiveSession {
  return Object.assign(createTestInteractiveSession(), {
    submit: vi.fn(),
    abort: vi.fn(),
    cancelQueue: vi.fn(),
    getMessages: vi.fn().mockReturnValue([]),
    getContextState: vi
      .fn()
      .mockReturnValue({ usedPercentage: 0, usedTokens: 0, maxTokens: 200000 }),
    isExecuting: vi.fn().mockReturnValue(false),
    getPendingPrompt: vi.fn().mockReturnValue(null),
    executeCommand: vi.fn().mockResolvedValue({ message: 'ok', success: true }),
    listCommands: vi.fn().mockReturnValue([]),
    on: vi.fn(),
    off: vi.fn(),
  });
}

/** The unwritten bytes of a socket whose peer reads everything. */
const drained = (): number => 0;

describe('createWsTransport', () => {
  it('accepts only the protocol session roles required by the carrier', () => {
    const transport = createWsTransport({ send: vi.fn(), pendingBytes: drained });
    expectTypeOf(transport).toMatchTypeOf<ITransportAdapter<IProtocolSession>>();
    expectTypeOf(transport.attach).toEqualTypeOf<(session: IProtocolSession) => void>();
  });

  it('returns an adapter with name "ws"', () => {
    const transport = createWsTransport({ send: vi.fn(), pendingBytes: drained });
    expect(transport.name).toBe('ws');
  });

  it('throws if start() is called without attach()', async () => {
    const transport = createWsTransport({ send: vi.fn(), pendingBytes: drained });
    await expect(transport.start()).rejects.toMatchObject({
      name: 'TransportLifecycleError',
      code: 'not-attached',
    });
  });

  it('onMessage is null before start()', () => {
    const transport = createWsTransport({ send: vi.fn(), pendingBytes: drained });
    expect(transport.onMessage).toBeNull();
  });

  it('provides onMessage after attach + start', async () => {
    const transport = createWsTransport({ send: vi.fn(), pendingBytes: drained });
    transport.attach(createMockSession() as never);
    await transport.start();
    expect(typeof transport.onMessage).toBe('function');
  });

  it('clears onMessage after stop()', async () => {
    const transport = createWsTransport({ send: vi.fn(), pendingBytes: drained });
    transport.attach(createMockSession() as never);
    await transport.start();
    await transport.stop();
    expect(transport.onMessage).toBeNull();
  });

  it('isolates an outbound failure, cleans subscriptions, and reports to the carrier owner', async () => {
    const handlers = new Map<string, (value: unknown) => void>();
    const session = createTestInteractiveSession({
      on: ((event: string, handler: (value: unknown) => void) => {
        handlers.set(event, handler);
      }) as IInteractiveSession['on'],
      off: ((event: string) => {
        handlers.delete(event);
      }) as IInteractiveSession['off'],
    });
    const onDeliveryError = vi.fn();
    const transport = createWsTransport({
      send: () => {
        throw new Error('functional adapter socket closed');
      },
      pendingBytes: drained,
      onDeliveryError,
    });
    transport.attach(session);
    await transport.start();

    expect(() =>
      handlers.get('branch_event')?.({
        kind: 'checkpoint_created',
        checkpointId: 'turn-0001',
        branchId: 'main',
      }),
    ).not.toThrow();
    expect(onDeliveryError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'functional adapter socket closed' }),
      'branch_event',
    );
    expect(handlers.size).toBe(0);
    expect(transport.onMessage).toBeNull();
  });

  it('stops sending to a peer that stops reading, and reports it to the carrier owner', async () => {
    const session = createMockSession();
    const send = vi.fn();
    const onDeliveryError = vi.fn();
    let unwritten = 0;
    const transport = createWsTransport({ send, pendingBytes: () => unwritten, onDeliveryError });
    transport.attach(session);
    await transport.start();
    const say = vi.mocked(session.on).mock.calls.find(([event]) => event === 'text_delta')![1] as (
      delta: string,
    ) => void;

    unwritten = DEFAULT_MAX_PENDING_BYTES;
    say('at the limit');
    expect(send).toHaveBeenCalledTimes(1);
    expect(onDeliveryError).not.toHaveBeenCalled();

    unwritten += 1;
    say('over it');
    say('after it');
    expect(send).toHaveBeenCalledTimes(1);
    expect(onDeliveryError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining('budget exceeded') }),
      'text_delta',
    );
    expect(transport.onMessage).toBeNull();
  });

  it('invokes the shared lifecycle conformance suite', async () => {
    await runTransportLifecycleConformance({
      subjectId: '@robota-sdk/agent-transport/ws#createWsTransport',
      kind: 'service',
      createAdapter: () => createWsTransport({ send: vi.fn(), pendingBytes: drained }),
      createSession: createMockSession,
      assertReady: (transport) => {
        if (typeof transport.onMessage !== 'function') throw new Error('WS handler not ready');
      },
      assertStopped: (transport) => {
        if (transport.onMessage !== null) throw new Error('WS handler still ready');
      },
    });
  });
});
