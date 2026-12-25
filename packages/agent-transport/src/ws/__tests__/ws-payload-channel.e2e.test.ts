import { randomBytes } from 'node:crypto';

import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';
import { decodeChannelFrame, encodeBinaryFrame } from '../../index';
import { describe, it, expect, afterEach, vi } from 'vitest';

import { WsTransport } from '../ws-transport-configurable.js';

import { openWsClient } from './ws-test-client.js';

import type { IWsTestClient } from './ws-test-client.js';
import type { IBinaryFrame } from '@robota-sdk/agent-interface/transport';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';

/**
 * Functional / user-execution test of payload channels.
 *
 * One WebSocket connection carries THREE things at once: the existing text-agent protocol
 * (`text_delta` …), opaque binary frames the transport never interprets, and a consumer-declared
 * custom event. The receiver must reassemble the bytes byte-identically and in order, while the
 * text-delta profile keeps working unchanged.
 */

type TListener = (...args: unknown[]) => void;

/** Minimal session double with a REAL emitter, so `text_delta` genuinely flows over the wire. */
function emittingSession(): IInteractiveSession & { emit: (event: string, arg: unknown) => void } {
  const listeners = new Map<string, Set<TListener>>();
  // The conformant double plus a real emitter. The hand-rolled partial this replaces was
  // `as unknown as IInteractiveSession` over nine members — a cast that let the double omit the rest,
  // including the ones the contract now requires, so this suite ran against a session shape no
  // implementation could actually have.
  const session = createTestInteractiveSession({
    // A spy, because a case below asserts on its calls. The double's default is a real no-op, which
    // is the right default and the wrong thing to assert against.
    submit: vi.fn().mockResolvedValue(undefined),
    getExecutionWorkspaceSnapshot: vi.fn().mockReturnValue({ entries: [] }),
    getContextState: vi.fn().mockReturnValue({ usedPercentage: 0, usedTokens: 0, maxTokens: 1 }),
    on: ((event: string, fn: TListener) => {
      const set = listeners.get(event) ?? new Set<TListener>();
      set.add(fn);
      listeners.set(event, set);
    }) as IInteractiveSession['on'],
    off: ((event: string, fn: TListener) => {
      listeners.get(event)?.delete(fn);
    }) as IInteractiveSession['off'],
  });
  return Object.assign(session, {
    emit: (event: string, arg: unknown) => {
      for (const fn of listeners.get(event) ?? []) fn(arg);
    },
  });
}

const started: WsTransport[] = [];
const clients: IWsTestClient[] = [];
afterEach(async () => {
  while (clients.length) await clients.pop()!.close();
  while (started.length) await started.pop()!.stop();
});

async function connect(port: number | undefined): Promise<IWsTestClient> {
  const client = openWsClient(port);
  clients.push(client);
  await client.opened;
  return client;
}

/** Collects items and settles `all` once the expected number has arrived. */
function collect<T>(expected: number): { items: T[]; add: (item: T) => void; all: Promise<void> } {
  const items: T[] = [];
  let settle!: () => void;
  const all = new Promise<void>((resolve) => (settle = resolve));
  return {
    items,
    all,
    add: (item) => {
      items.push(item);
      if (items.length === expected) settle();
    },
  };
}

describe('WsTransport payload-agnostic channels (e2e)', () => {
  it('carries interleaved text deltas, opaque binary frames, and a custom event on one connection', async () => {
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'this case is about payload channels, not admission',
    });
    const channel = transport.registerChannel<{ manifest: { name: string; size: number } }>({
      name: 'file',
      events: ['manifest'],
      binary: true,
    });
    const session = emittingSession();
    transport.attach(session);
    await transport.start();
    started.push(transport);

    // A payload the transport must NOT understand: random bytes, invalid UTF-8, JSON-hostile.
    const blob = randomBytes(64 * 1024);
    const CHUNK = 4096;
    const expectedChunks = Math.ceil(blob.byteLength / CHUNK);

    // Receiver side: split text (agent protocol) from binary (payload-agnostic carrier).
    const received = collect<IBinaryFrame>(expectedChunks);
    const customEvents: { name: string; size: number }[] = [];
    const client = openWsClient(transport.boundPort);
    clients.push(client);
    client.ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const decoded = decodeChannelFrame(new Uint8Array(data as Buffer));
      if (!decoded.ok) throw new Error(decoded.error);
      if (decoded.frame.kind === 'binary') received.add(decoded.frame);
      else customEvents.push(decoded.frame.payload as { name: string; size: number });
    });
    await client.opened;

    channel.sendEvent('manifest', { name: 'payload.bin', size: blob.byteLength });
    for (let offset = 0; offset < blob.byteLength; offset += CHUNK) {
      channel.sendBinary(new Uint8Array(blob.subarray(offset, offset + CHUNK)));
      // Interleave the text-agent profile on the SAME connection.
      session.emit('text_delta', `chunk@${offset} `);
    }

    await received.all;
    await client.next('text_delta', { count: expectedChunks });

    // 1. Custom (consumer-declared) event arrived.
    expect(customEvents).toEqual([{ name: 'payload.bin', size: blob.byteLength }]);

    // 2. Frames arrived in order (WS preserves per-connection frame order) and seq is monotonic.
    expect(received.items.map((f) => f.seq)).toEqual(
      Array.from({ length: expectedChunks }, (_, i) => i + 1), // seq 0 was the manifest event
    );

    // 3. Byte-identical reassembly.
    const reassembled = Buffer.concat(received.items.map((f) => Buffer.from(f.payload)));
    expect(reassembled.byteLength).toBe(blob.byteLength);
    expect(reassembled.equals(blob)).toBe(true);

    // 4. The text-agent profile is untouched: the connect handshake + every delta came through.
    expect(client.received[0]?.type).toBe('messages');
    expect(client.ofType('text_delta')).toHaveLength(expectedChunks);
  });

  it('reassembles an opaque upload sent by the client, byte-identically and in order', async () => {
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'this case is about payload channels, not admission',
    });
    const channel = transport.registerChannel({ name: 'upload', events: [], binary: true });
    transport.attach(emittingSession());
    await transport.start();
    started.push(transport);

    const { ws } = await connect(transport.boundPort);
    const blob = randomBytes(20_000);
    const CHUNK = 3000;
    const expectedChunks = Math.ceil(blob.byteLength / CHUNK);
    const inbound = collect<IBinaryFrame>(expectedChunks);
    channel.onBinary(inbound.add);
    for (let offset = 0, seq = 0; offset < blob.byteLength; offset += CHUNK, seq += 1) {
      ws.send(
        encodeBinaryFrame({
          kind: 'binary',
          channel: 'upload',
          seq,
          payload: new Uint8Array(blob.subarray(offset, offset + CHUNK)),
        }),
        { binary: true },
      );
    }

    await inbound.all;
    expect(inbound.items.map((f) => f.seq)).toEqual(
      Array.from({ length: expectedChunks }, (_, i) => i),
    );
    const reassembled = Buffer.concat(inbound.items.map((f) => Buffer.from(f.payload)));
    expect(reassembled.equals(blob)).toBe(true);
  });

  it('answers an unroutable inbound frame with a protocol_error instead of dropping it', async () => {
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'this case is about payload channels, not admission',
    });
    transport.attach(emittingSession());
    await transport.start();
    started.push(transport);

    const client = await connect(transport.boundPort);

    client.ws.send(
      encodeBinaryFrame({
        kind: 'binary',
        channel: 'never-registered',
        seq: 0,
        payload: Uint8Array.from([1, 2, 3]),
      }),
      { binary: true },
    );

    const [error] = await client.next('protocol_error');
    expect(error?.message).toMatch(/never-registered/);
  });

  it('keeps the text-agent profile working when no channel is registered at all', async () => {
    const transport = new WsTransport({
      port: 0,
      open: true,
      openReason: 'this case is about payload channels, not admission',
    });
    const session = emittingSession();
    const submitted = new Promise<void>((resolve) =>
      vi.mocked(session.submit).mockImplementation(async () => {
        resolve();
        return undefined as never;
      }),
    );
    transport.attach(session);
    await transport.start();
    started.push(transport);

    const client = await connect(transport.boundPort);

    client.send({ type: 'submit', prompt: 'hello' });
    await submitted;
    session.emit('text_delta', 'hi');
    await client.next('text_delta');

    expect(client.received[0]?.type).toBe('messages');
  });
});
