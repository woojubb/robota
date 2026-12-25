/**
 * What a runtime can tell about a client that reads slowly, and what it does when it ends the link:
 * the attach carrier bounds a slow terminal by the bytes its socket still holds (1 MiB), so the link
 * must report the same number, and a runtime that ends a link right after answering (it certifies,
 * then ends the spawner's link) must not lose the answer that is still queued.
 */
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { Duplex } from 'node:stream';

import {
  createLinkInitiator,
  createRuntimeIdentity,
  startSpawnerExchange,
  type IInitiatorLink,
} from '@robota-sdk/agent-keyring';
import { afterEach, describe, expect, it } from 'vitest';

import { LINK_REQUEST_LINE, type IAdmittedRuntimeLink, type IRuntimeLinkPorts } from '../index.js';
import { decodeRuntimeMessage } from '../owner-vocabulary.js';
import {
  openSpawner,
  connect,
  controlEndpoint,
  frame,
  frameReader,
  listen,
  recordingRuntime,
  until,
  type IListening,
} from './harness.js';

const servers: IListening[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const FRAME_BYTES = 512 * 1024;
const text = (size: number): string =>
  JSON.stringify({ type: 'text_delta', delta: 'x'.repeat(size) });

interface IReadingLater {
  readonly link: IAdmittedRuntimeLink;
  readonly record: ReturnType<typeof recordingRuntime>['record'];
  readonly socket: Socket;
  /** The runtime's end of the same connection. */
  readonly runtimeSide: Socket;
  readonly reader: ReturnType<typeof frameReader>;
  readonly opened: IInitiatorLink;
}

/**
 * A spawner link whose client has finished the handshake and read the custody notice, then stops
 * reading: everything the runtime sends from here on waits in the sockets and in the runtime.
 */
async function slowReader(closeFlushTimeoutMs?: number): Promise<IReadingLater> {
  const identity = createRuntimeIdentity();
  const exchange = startSpawnerExchange();
  const { spawnerKey, instancePublicKey } = exchange.complete(
    identity.answerSpawnerExchange(exchange.message),
  );
  const runtime = recordingRuntime(identity);
  const serve = controlEndpoint(identity, runtime.admit, {
    ...(closeFlushTimeoutMs === undefined ? {} : { closeFlushTimeoutMs }),
  });
  let runtimeSide: Socket | undefined;
  const server = await listen((accepted) => {
    runtimeSide = accepted;
    serve(accepted);
  });
  servers.push(server);
  const socket = await connect(server.port);
  const reader = frameReader(socket);
  const initiator = createLinkInitiator({ mode: 'spawner', spawnerKey, instancePublicKey });
  socket.write(Buffer.concat([Buffer.from(LINK_REQUEST_LINE), frame(initiator.hello())]));
  const { proof, link } = initiator.answer((await reader.next())!);
  socket.write(frame(proof));
  expect(decodeRuntimeMessage(link.open((await reader.next())!).plaintext)?.op).toBe('custody');
  await until(() => runtime.record.links.length === 1);
  return {
    link: runtime.record.links[0]!,
    record: runtime.record,
    socket,
    runtimeSide: runtimeSide!,
    reader,
    opened: link,
  };
}

/** Sends frames until the runtime still holds some of them, and returns how many it sent. */
function sendUntilQueued(link: IAdmittedRuntimeLink): number {
  let sent = 0;
  while (link.pendingBytes() === 0) {
    if (sent >= 256)
      throw new Error('The runtime never held a byte back from a client that does not read.');
    link.sendSession(text(FRAME_BYTES));
    sent += 1;
  }
  return sent;
}

describe('pending bytes of a link', () => {
  it('count what a client that does not read has not taken, and fall back to zero once it reads', async () => {
    const { link, socket, reader } = await slowReader();
    expect(link.pendingBytes()).toBe(0);
    socket.pause();

    const sent = sendUntilQueued(link);
    expect(sent).toBeGreaterThan(0);
    expect(link.pendingBytes()).toBeGreaterThan(0);

    socket.resume();
    for (let index = 0; index < sent; index += 1) expect(await reader.next()).toBeDefined();
    await until(() => link.pendingBytes() === 0);
    socket.destroy();
  });

  it('are zero once the link is gone', async () => {
    const { link, socket, record } = await slowReader();
    socket.destroy();
    await until(() => record.closed === 1);
    expect(link.pendingBytes()).toBe(0);
  });
});

describe('closing a link', () => {
  it('delivers what was queued before it ends', async () => {
    const { link, socket, reader, opened } = await slowReader();
    socket.pause();
    const queued = sendUntilQueued(link);
    const sent = queued + 8;
    for (let index = queued; index < sent; index += 1) link.sendSession(text(FRAME_BYTES));

    link.close();
    expect(link.closed).toBe(true);
    link.sendSession(text(16));

    socket.resume();
    let delivered = 0;
    for (
      let frameBytes = await reader.next();
      frameBytes !== undefined;
      frameBytes = await reader.next()
    ) {
      expect(opened.open(frameBytes).kind).toBe('session');
      delivered += 1;
    }
    expect(delivered).toBe(sent);
    socket.destroy();
  });

  it('cuts a client that does not take what is queued once the grace has passed', async () => {
    const { link, socket, record, runtimeSide } = await slowReader(100);
    // No write of the runtime's stream finishes, so only the cut can end it: how much a socket takes
    // for a client that does not read is the platform's choice.
    runtimeSide._write = () => undefined;
    link.sendSession(text(16));

    link.close();
    // Still held back for the client while the grace runs, then cut.
    expect(link.pendingBytes()).toBeGreaterThan(0);
    await until(() => record.closed === 1);
    expect(link.pendingBytes()).toBe(0);
    socket.destroy();
  });

  it('hears nothing more from the client', async () => {
    const { link, socket, runtimeSide, record, opened } = await slowReader();
    const late = frame(opened.seal('session', Buffer.from(JSON.stringify({ type: 'get-status' }))));
    let arrived = 0;
    runtimeSide.on('data', (chunk: Buffer) => {
      arrived += chunk.length;
    });

    link.close();
    // Pushed into the runtime's stream, not written by the client: whether bytes still in flight are
    // read before the flushed socket closes, and what the client then sees, is the platform's choice.
    runtimeSide.push(late);

    expect(arrived).toBe(late.length);
    expect(record.sessionData).toEqual([]);
    // Dropped unparsed: even a length no link may announce does not cut what is still going out.
    runtimeSide.push(Buffer.alloc(4, 0xff));
    expect(runtimeSide.destroyed).toBe(false);
    socket.destroy();
  });
});

/**
 * A connection in memory with a socket's reset: a runtime end destroyed while bytes sent to it are
 * unread loses the connection. `hold` keeps what the client sends, its close included, in flight.
 * Without `halfClose` it is a Windows control pipe: ending the runtime's side tells the client
 * nothing, destroying it does.
 */
function connection(halfClose = true) {
  let inFlight: Array<Buffer | null> | undefined;
  let reset = false;
  const arrive = (chunk: Buffer | null): void => {
    if (inFlight) inFlight.push(chunk);
    else runtimeSide.push(chunk);
  };
  const clientSide: Duplex = new Duplex({
    read: () => undefined,
    write: (chunk: Buffer, _encoding, done) => {
      arrive(chunk);
      done();
    },
    destroy: (error, done) => {
      arrive(null);
      done(error);
    },
  });
  const runtimeSide: Duplex = new Duplex({
    read: () => undefined,
    write: (chunk: Buffer, _encoding, done) => {
      clientSide.push(chunk);
      done();
    },
    ...(halfClose
      ? {
          final: (done: () => void) => {
            clientSide.push(null);
            done();
          },
        }
      : {}),
    destroy: (error, done) => {
      reset = (inFlight?.length ?? 0) > 0;
      if (!halfClose) clientSide.push(null);
      done(error);
    },
  });
  return {
    runtimeSide,
    clientSide,
    wasReset: () => reset,
    hold: () => {
      inFlight = [];
    },
    /** What was held arrives, its bytes as one chunk. */
    deliver: () => {
      const held = inFlight ?? [];
      inFlight = undefined;
      const bytes = held.filter((chunk) => chunk !== null);
      if (bytes.length > 0) runtimeSide.push(Buffer.concat(bytes));
      if (bytes.length < held.length) runtimeSide.push(null);
    },
  };
}

/** A spawner link over a connection in memory. */
async function linkedInMemory(
  options: {
    readonly closeFlushTimeoutMs?: number;
    readonly closeOnMessage?: boolean;
    readonly halfClose?: boolean;
  } = {},
) {
  const identity = createRuntimeIdentity();
  const exchange = startSpawnerExchange();
  const { spawnerKey, instancePublicKey } = exchange.complete(
    identity.answerSpawnerExchange(exchange.message),
  );
  const runtime = recordingRuntime(identity);
  const admit = (link: IAdmittedRuntimeLink): IRuntimeLinkPorts => {
    const ports = runtime.admit(link);
    if (options.closeOnMessage !== true) return ports;
    const receive = (data: string): void => {
      ports.session.receive(data);
      link.close();
    };
    return { ...ports, session: { receive } };
  };
  const wire = connection(options.halfClose);
  controlEndpoint(identity, admit, options)(wire.runtimeSide as Socket);
  const client = await openSpawner(wire.clientSide, spawnerKey, instancePublicKey);
  return { ...wire, client, link: runtime.record.links[0]!, record: runtime.record };
}

describe('closing a link the client is writing to', () => {
  it('delivers its last answer and resets nothing, and lets go of the link before the client has closed', async () => {
    const { runtimeSide, client, link, record, wasReset, hold, deliver } = await linkedInMemory();
    const received: unknown[] = [];
    client.session.onMessage((message) => received.push(message));
    hold();
    client.session.send({ type: 'get-messages' });
    link.sendSession(JSON.stringify({ type: 'text_delta', delta: 'last' }));
    const flushed = once(runtimeSide, 'finish');

    link.close();
    await flushed;
    await client.closed;

    expect(received).toEqual([{ type: 'text_delta', delta: 'last' }]);
    expect(record.closed).toBe(1);
    expect(wasReset()).toBe(false);
    const closed = once(runtimeSide, 'close');
    deliver();
    await closed;
    expect(wasReset()).toBe(false);
    expect(record.sessionData).toEqual([]);
    expect(record.closed).toBe(1);
  });

  it('cuts a client that takes everything and never closes, once the grace has passed', async () => {
    const { runtimeSide, link, hold } = await linkedInMemory({ closeFlushTimeoutMs: 20 });
    hold();
    const closed = once(runtimeSide, 'close');
    link.close();
    await closed;
  });

  it('ends without the flush grace on a stream whose end does not reach the client', async () => {
    const { client, link } = await linkedInMemory({ halfClose: false });
    const received: unknown[] = [];
    client.session.onMessage((message) => received.push(message));
    link.sendSession(JSON.stringify({ type: 'text_delta', delta: 'last' }));

    link.close();
    await client.closed;

    expect(received).toEqual([{ type: 'text_delta', delta: 'last' }]);
  });

  it('hears nothing behind the message that made the runtime close', async () => {
    const { client, record, hold, deliver } = await linkedInMemory({ closeOnMessage: true });
    hold();
    client.session.send({ type: 'get-messages' });
    client.session.send({ type: 'get-status' });
    deliver();
    await client.closed;
    expect(record.sessionData).toEqual([JSON.stringify({ type: 'get-messages' })]);
  });
});
