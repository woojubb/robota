import { createServer } from 'node:http';
import { connect } from 'node:net';

import { runTransportLifecycleConformance } from '@robota-sdk/agent-interface/transport/testing';
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import { describe, it, expect, expectTypeOf, vi, afterEach } from 'vitest';

import { WsTransport } from '../ws-transport-configurable.js';

import { openWsClient } from './ws-test-client.js';

import type { IConfigurableTransport } from '@robota-sdk/agent-interface/transport';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';
import type { IProtocolSession } from '../../index';
import type * as NodeHttp from 'node:http';

vi.mock('node:http', async (importOriginal) => {
  const http = await importOriginal<typeof NodeHttp>();
  return { ...http, createServer: vi.fn(http.createServer) };
});

/**
 * `stop()` must resolve even with a client still connected.
 *
 * Before the fix, `stop()` did `wss.close(cb)`, whose callback fires only after every client socket is gone,
 * so a live client made `stop()` hang forever. The fix sends a close frame to each client and terminates any
 * survivor at a 5s deadline, so the server-close callback always resolves.
 */

function mockSession(): IInteractiveSession {
  return Object.assign(createTestInteractiveSession(), {
    getMessages: vi.fn().mockReturnValue([]),
    getExecutionWorkspaceSnapshot: vi.fn().mockReturnValue({ entries: [] }),
    on: vi.fn(),
    off: vi.fn(),
    submit: vi.fn(),
    abort: vi.fn(),
    cancelQueue: vi.fn(),
  });
}

const started: WsTransport[] = [];
afterEach(async () => {
  while (started.length) await started.pop()!.stop();
});

describe('WsTransport lifecycle', () => {
  it('accepts only the protocol session roles required by the carrier', () => {
    const transport = new WsTransport({
      open: true,
      openReason: 'type compatibility test',
    });
    expectTypeOf(transport).toMatchTypeOf<IConfigurableTransport<IProtocolSession>>();
    expectTypeOf(transport.attach).toEqualTypeOf<(session: IProtocolSession) => void>();
  });

  it('stop() closes a still-connected client gracefully and resolves', async () => {
    const t = new WsTransport({
      port: 0,
      open: true,
      openReason: 'this case is about the stop() lifecycle, not admission',
    });
    t.attach(mockSession());
    await t.start();
    started.push(t);

    const client = openWsClient(t.boundPort);
    await client.opened;

    await t.stop();

    // 1001 is the server's close frame; a socket cut at the terminate deadline reads 1006.
    expect((await client.closed).code).toBe(1001);
  });

  it('stop() resolves although a connection never becomes a WebSocket, and still tells the clients', async () => {
    const t = new WsTransport({
      port: 0,
      open: true,
      openReason: 'this case is about the stop() lifecycle, not admission',
    });
    t.attach(mockSession());
    await t.start();
    started.push(t);
    const client = openWsClient(t.boundPort);
    await client.opened;
    const socket = connect(t.boundPort!, '127.0.0.1');
    const answer = new Promise((resolve) => socket.once('data', (data) => resolve(String(data))));
    const ended = new Promise((resolve) => socket.once('close', resolve));
    // The answer to the first request shows that the server holds this connection, and has read the
    // start of a second request that never ends.
    socket.write('GET / HTTP/1.1\r\nHost: peer\r\n\r\nGET /');
    await expect(answer).resolves.toMatch(/^HTTP\/1\.1 400 /);

    await t.stop();
    await ended;
    expect((await client.closed).code).toBe(1001);
  });

  it('can retry start after a bind failure without an intervening stop', async () => {
    const http = await vi.importActual<typeof NodeHttp>('node:http');
    vi.mocked(createServer).mockImplementationOnce((...args: unknown[]) => {
      const server = http.createServer(args[0] as NodeHttp.RequestListener);
      server.listen = () => {
        const error = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' });
        process.nextTick(() => server.emit('error', error));
        return server;
      };
      return server;
    });
    const transport = new WsTransport({
      port: 0,
      maxRetries: 0,
      open: true,
      openReason: 'bind failure lifecycle regression',
    });
    transport.attach(mockSession());

    await expect(transport.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    await expect(transport.start()).resolves.toBeUndefined();
    started.push(transport);
    expect(transport.boundPort).toBeGreaterThan(0);
  });

  it('invokes the shared lifecycle conformance suite', async () => {
    await runTransportLifecycleConformance({
      subjectId: '@robota-sdk/agent-transport/ws#WsTransport',
      kind: 'service',
      createAdapter: () =>
        new WsTransport({
          port: 0,
          open: true,
          openReason: 'lifecycle conformance',
        }),
      createSession: mockSession,
      assertReady: (transport) => {
        if (transport.boundPort === undefined) throw new Error('WS endpoint not bound');
      },
      assertStopped: (transport) => {
        if (transport.boundPort !== undefined) throw new Error('WS endpoint still bound');
      },
    });
  });
});
