/**
 * The read-only observer listener `--serve --observer-port` opens beside the driver listener, over
 * real loopback sockets: the transport registry the CLI builds, a session double that records what
 * reaches it, no model and no provider. It admits only its own token, grants `observe` and nothing
 * more, is no `/transport` entry, and binds exactly the port it was given.
 * Every listener asks the system for a free port unless a case holds the port it names.
 */
import { request } from 'node:http';
import { createServer, type Server } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import {
  cleanupTestProductRuntimes,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import { createCliUsageTransportRegistry } from '../../usage/usage-transport-registry.js';

import type {
  IInteractiveSession,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';

const OBSERVER_TOKEN = 'o'.repeat(40);
const WRONG_TOKEN = 'w'.repeat(40);
/** Above the driver listener's default port and every port it would walk to from there. */
const ABOVE_DEFAULT_PORTS = 7_090;

type TFrame = { readonly type: string; readonly [key: string]: unknown };

interface IClient {
  readonly socket: WebSocket;
  /** Every frame received so far, in order. */
  readonly frames: TFrame[];
  /** The close the server ended the connection with. */
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
}

const sockets: WebSocket[] = [];
const blockers: Server[] = [];
const registries: Array<{ stopAll(): Promise<unknown> }> = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await Promise.all(registries.splice(0).map((registry) => registry.stopAll()));
  await Promise.all(
    blockers.splice(0).map((blocker) => new Promise<void>((done) => blocker.close(() => done()))),
  );
  vi.unstubAllEnvs();
  cleanupTestProductRuntimes();
});

/** The slice of a session the connection setup and the protocol handler read, recording what they call. */
function createSessionDouble() {
  type TListener = (...args: unknown[]) => void;
  const listeners = new Map<string, Set<TListener>>();
  const double = {
    on: vi.fn((event: string, listener: TListener) => {
      const registered = listeners.get(event) ?? new Set<TListener>();
      registered.add(listener);
      listeners.set(event, registered);
    }),
    off: vi.fn((event: string, listener: TListener) => {
      listeners.get(event)?.delete(listener);
    }),
    getActiveDriverId: vi.fn(() => null),
    getMessages: vi.fn(() => []),
    getExecutionWorkspaceSnapshot: vi.fn(() => ({
      sessionId: 'session-double',
      updatedAt: '2026-01-01T00:00:00.000Z',
      entries: [],
    })),
    getPendingPrompt: vi.fn(() => null),
    getPendingCount: vi.fn(() => 0),
    submit: vi.fn(async (_prompt: string) => undefined),
    executeCommand: vi.fn(async () => undefined),
    abort: vi.fn(),
    cancelQueue: vi.fn(),
  };
  return {
    session: double as unknown as IInteractiveSession,
    double,
    emit: (event: string, ...args: unknown[]): void => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    subscribedEvents: (): string[] => double.on.mock.calls.map(([event]) => event),
  };
}

/** The CLI's registry with the observer listener on, its session bound, nothing started yet. */
async function observerRuntime(port = 0) {
  vi.stubEnv('PRODUCT_WS_TOKEN', undefined);
  const runtime = createTestProductRuntime('test-product', { PRODUCT_WS_PORT: '0' });
  const wiring = createCliUsageTransportRegistry(
    runtime,
    {} as IInteractiveSessionStore,
    false,
    false,
    undefined,
    false,
    undefined,
    undefined,
    { port, token: OBSERVER_TOKEN },
  );
  const { observerTransport } = wiring;
  if (observerTransport === undefined) throw new Error('The observer transport was not built.');
  const sessionDouble = createSessionDouble();
  wiring.bindTransports(sessionDouble.session);
  registries.push(wiring.registry);
  return { ...wiring, observerTransport, ...sessionDouble };
}

/** Starts both listeners and reads back the ports the system gave them. */
async function startedRuntime() {
  const runtime = await observerRuntime();
  await runtime.registry.startAll();
  const driverPort = runtime.wsTransport.boundPort;
  const observerPort = runtime.observerTransport.boundPort;
  if (driverPort === undefined || observerPort === undefined)
    throw new Error('A started listener reports the port it is bound to.');
  return { ...runtime, driverPort, observerPort };
}

/** Opens a socket and records its frames; resolves once the upgrade has happened. */
function connect(port: number, query = ''): Promise<IClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`);
  sockets.push(socket);
  const frames: TFrame[] = [];
  socket.on('message', (data) => frames.push(JSON.parse(String(data)) as TFrame));
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve({ socket, frames, closed }));
    socket.on('error', reject);
  });
}

function waitForFrame(client: IClient, matches: (frame: TFrame) => boolean): Promise<TFrame> {
  return new Promise((resolve, reject) => {
    const found = client.frames.find(matches);
    if (found !== undefined) {
      resolve(found);
      return;
    }
    const onMessage = (): void => {
      const hit = client.frames.find(matches);
      if (hit === undefined) return;
      client.socket.off('message', onMessage);
      resolve(hit);
    };
    client.socket.on('message', onMessage);
    void client.closed.then(() =>
      reject(new Error(`No matching frame arrived; received ${JSON.stringify(client.frames)}`)),
    );
  });
}

const ofType = (type: string) => (frame: TFrame) => frame.type === type;

function send(client: IClient, message: object): void {
  client.socket.send(JSON.stringify(message));
}

function plainGet(port: number): Promise<{ status: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port, path: '/' }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    sent.on('error', reject);
    sent.end();
  });
}

describe('the observer listener in the transport registry', () => {
  it('opens its own port beside the driver listener, and the registry starts and stops it', async () => {
    const { registry, wsTransport, observerTransport } = await observerRuntime();
    expect(observerTransport.boundPort).toBeUndefined();

    await registry.startAll();

    const driverPort = wsTransport.boundPort!;
    const observerPort = observerTransport.boundPort!;
    // The driver listener read its port from the environment, which asked for any free one.
    expect(driverPort).toBeGreaterThan(ABOVE_DEFAULT_PORTS);
    expect(observerPort).not.toBe(driverPort);
    expect(await plainGet(observerPort)).toEqual({ status: 400, body: 'WebSocket endpoint' });
    expect(registry.getEnabled().map((transport) => transport.name)).toEqual(['ws', 'ws-observer']);

    await registry.stopAll();
    expect(observerTransport.boundPort).toBeUndefined();
    await expect(plainGet(observerPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('is no `/transport` entry: it is neither listed nor switchable', async () => {
    const { registry } = await observerRuntime();

    expect(registry.getAll().map((entry) => entry.transport.name)).toEqual(['ws']);
    await expect(registry.setEnabled('ws-observer', false)).rejects.toMatchObject({
      code: 'not-configurable',
    });
  });

  it('is built only when asked for', async () => {
    vi.stubEnv('PRODUCT_WS_TOKEN', undefined);
    const wiring = createCliUsageTransportRegistry(
      createTestProductRuntime('test-product'),
      {} as IInteractiveSessionStore,
      false,
      false,
    );
    wiring.bindTransports(createSessionDouble().session);

    expect(wiring.observerTransport).toBeUndefined();
    expect(wiring.registry.getEnabled().map((transport) => transport.name)).toEqual(['ws']);
  });
});

describe('who the observer listener admits', () => {
  it.each([
    ['no token', ''],
    ['a wrong token', `?token=${WRONG_TOKEN}`],
  ])('closes %s before any frame', async (_name, query) => {
    const { observerPort } = await startedRuntime();

    const client = await connect(observerPort, query);

    expect(await client.closed).toEqual({ code: 1008, reason: 'unauthorized' });
    expect(client.frames).toEqual([]);
  });

  it('refuses the driver listener token, which would let a driver watch without the observer token', async () => {
    const { wsTransport, observerPort } = await startedRuntime();
    const driverToken = wsTransport.resolvedToken;
    expect(driverToken).toMatch(/\S{32,}/);

    const client = await connect(observerPort, `?token=${driverToken}`);

    expect(await client.closed).toEqual({ code: 1008, reason: 'unauthorized' });
    expect(client.frames).toEqual([]);
  });

  it('keeps the driver listener closed to the observer token', async () => {
    const { driverPort } = await startedRuntime();

    const client = await connect(driverPort, `?token=${OBSERVER_TOKEN}`);

    expect(await client.closed).toEqual({ code: 1008, reason: 'unauthorized' });
    expect(client.frames).toEqual([]);
  });

  it('serves the session to a client with the right token, as an observer', async () => {
    const { observerPort, emit, double, subscribedEvents } = await startedRuntime();

    const client = await connect(observerPort, `?token=${OBSERVER_TOKEN}`);
    await waitForFrame(client, ofType('messages'));
    await waitForFrame(client, ofType('execution_workspace_event'));
    expect(double.getMessages).toHaveBeenCalled();

    emit('text_delta', 'hello');
    expect(await waitForFrame(client, ofType('text_delta'))).toMatchObject({
      type: 'text_delta',
      delta: 'hello',
    });

    send(client, { type: 'get-surface-role' });
    expect(await waitForFrame(client, ofType('surface_role'))).toEqual({
      type: 'surface_role',
      role: 'observe',
    });
    // An observer never receives prompts, so a session with only observers attached fails a
    // prompt closed instead of parking it where nobody may answer.
    expect(subscribedEvents()).toContain('text_delta');
    expect(subscribedEvents()).not.toContain('permission_request');
    expect(subscribedEvents()).not.toContain('ask_request');
  });

  it('refuses a client that asks for the driver role, and accepts one that asks for less', async () => {
    const { observerPort } = await startedRuntime();

    const driving = await connect(observerPort, `?token=${OBSERVER_TOKEN}&role=drive`);
    expect(await driving.closed).toEqual({ code: 1008, reason: 'role-not-granted' });
    expect(driving.frames).toEqual([]);

    const observing = await connect(observerPort, `?token=${OBSERVER_TOKEN}&role=observe`);
    await waitForFrame(observing, ofType('messages'));
    send(observing, { type: 'get-surface-role' });
    expect(await waitForFrame(observing, ofType('surface_role'))).toEqual({
      type: 'surface_role',
      role: 'observe',
    });
  });
});

describe('what an observer may not do', () => {
  it.each([
    ['submit', { type: 'submit', prompt: 'x' }, 'submit'],
    ['command', { type: 'command', name: 'help' }, 'executeCommand'],
    ['abort', { type: 'abort' }, 'abort'],
    ['cancel-queue', { type: 'cancel-queue' }, 'cancelQueue'],
  ] as const)(
    'answers %s with a protocol error and never reaches the session',
    async (type, message, method) => {
      const { observerPort, double } = await startedRuntime();
      const client = await connect(observerPort, `?token=${OBSERVER_TOKEN}`);
      await waitForFrame(client, ofType('messages'));

      send(client, message);

      expect(await waitForFrame(client, ofType('protocol_error'))).toEqual({
        type: 'protocol_error',
        message: `Not permitted for an observer: ${type}`,
      });
      expect(double[method]).not.toHaveBeenCalled();
      expect(double.submit).not.toHaveBeenCalled();
    },
  );

  it('is told apart from a driver by the same message reaching the session on the driver listener', async () => {
    const { wsTransport, driverPort, double } = await startedRuntime();
    const client = await connect(driverPort, `?token=${wsTransport.resolvedToken}`);
    await waitForFrame(client, ofType('messages'));

    send(client, { type: 'submit', prompt: 'x' });

    expect(await waitForFrame(client, ofType('pending'))).toMatchObject({ type: 'pending' });
    expect(double.submit).toHaveBeenCalledTimes(1);
    expect(double.submit.mock.calls[0]?.[0]).toBe('x');
  });
});

describe('the port the observer listener is given', () => {
  it('is the only one it tries: a busy port fails the start and the listener does not move', async () => {
    // Held for the whole case; the shared cleanup closes it.
    const blocker = createServer();
    blockers.push(blocker);
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(0, '127.0.0.1', resolve);
    });
    const address = blocker.address();
    if (address === null || typeof address === 'string')
      throw new Error('The blocker has no port.');
    const { registry, wsTransport, observerTransport } = await observerRuntime(address.port);

    const failure: unknown = await registry.startAll().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({ name: 'TransportStartupError', transportName: 'ws-observer' });
    expect((failure as { cause?: unknown }).cause).toMatchObject({ code: 'EADDRINUSE' });
    expect(observerTransport.boundPort).toBeUndefined();
    // The driver listener opened first and is rolled back, so a failed start leaves nothing open.
    expect(wsTransport.boundPort).toBeUndefined();
  });
});

describe('stopping the runtime', () => {
  it('closes the connections and frees the ports of both listeners', async () => {
    const { registry, wsTransport, observerTransport, observerPort, driverPort } =
      await startedRuntime();
    const observer = await connect(observerPort, `?token=${OBSERVER_TOKEN}`);
    const driver = await connect(driverPort, `?token=${wsTransport.resolvedToken}`);
    await waitForFrame(observer, ofType('messages'));
    await waitForFrame(driver, ofType('messages'));

    expect(await registry.stopAll()).toEqual({ errors: [] });

    expect((await observer.closed).code).toBe(1001);
    expect((await driver.closed).code).toBe(1001);
    expect(observerTransport.boundPort).toBeUndefined();
    expect(wsTransport.boundPort).toBeUndefined();
    await expect(plainGet(observerPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await expect(plainGet(driverPort)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
