import { afterEach, describe, expect, it, vi } from 'vitest';

import { randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';

import {
  StunAttr,
  StunClass,
  StunMethod,
  attribute,
  decodeStun,
  encodeStun,
  readErrorCode,
} from '../stun-message.js';
import { TurnServer, type ITurnServerOptions, type TTurnDatagramOutcome } from '../turn-server.js';
import {
  Arrivals,
  TurnTestClient,
  lifetimeOf,
  relayedAddress,
  udpPeer,
} from './turn-test-client.js';

/** The servers' clock stands still unless a test moves it, so no budget refills and nothing expires. */
const NOW = Date.UTC(2026, 0, 1);

const servers: TurnServer[] = [];
const closers: (() => void)[] = [];
/** What the servers report, datagram by datagram. */
const handled = new Arrivals<TTurnDatagramOutcome>();

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  for (const server of servers.splice(0)) await server.close();
});

async function serve(over: Partial<ITurnServerOptions> = {}): Promise<TurnServer> {
  const server = await TurnServer.start({
    host: '127.0.0.1',
    port: 0,
    now: () => NOW,
    onDatagram: (outcome) => handled.add(outcome),
    authorize: (username) =>
      Promise.resolve(
        username.startsWith('user-') ? { owner: username.slice(5, 6), password: 'pw' } : undefined,
      ),
    ...over,
  });
  servers.push(server);
  return server;
}

async function client(
  server: TurnServer,
  username: string,
  password = 'pw',
): Promise<TurnTestClient> {
  const created = await TurnTestClient.connect(server.address, username, password);
  closers.push(() => created.close());
  return created;
}

async function peer(): Promise<Awaited<ReturnType<typeof udpPeer>>> {
  const created = await udpPeer();
  closers.push(() => created.close());
  return created;
}

describe('TURN server (RFC 8656 over UDP)', () => {
  it('relays both ways: Send/Data indications, then ChannelData once a channel is bound', async () => {
    const server = await serve();
    const turn = await client(server, 'user-a1');
    const allocated = await turn.allocate();
    expect(allocated.ok).toBe(true);
    const relayed = relayedAddress(allocated)!;
    expect(relayed.address).toBe('127.0.0.1');
    const remote = await peer();

    const atPeer = remote.received.next(2);
    const atClient = turn.data.next(2);

    // Nothing is relayed to or from a peer without a permission.
    const unpermitted = handled.next(2);
    turn.sendTo(remote.address, Buffer.from('early'));
    remote.send(relayed, Buffer.from('unasked'));
    expect(await unpermitted).toEqual(['no-permission', 'no-permission']);

    expect((await turn.permit(remote.address)).ok).toBe(true);
    const indicated = handled.next(2);
    turn.sendTo(remote.address, Buffer.from('to peer'));
    remote.send(relayed, Buffer.from('to client'));
    expect(await indicated).toEqual(['relayed', 'relayed']);

    expect((await turn.bindChannel(0x4001, remote.address)).ok).toBe(true);
    turn.sendOnChannel(0x4001, Buffer.from('channel out'));
    remote.send(relayed, Buffer.from('channel in'));
    expect((await atPeer).map(String)).toEqual(['to peer', 'channel out']);
    expect(await atClient).toEqual([
      { from: remote.address, payload: Buffer.from('to client') },
      { from: { address: 'channel', port: 0x4001 }, payload: Buffer.from('channel in') },
    ]);
  });

  it('refuses what it does not do rather than half-doing it', async () => {
    const server = await serve();
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate([], 6)).code).toBe(442); // TCP relaying
    expect(
      (await turn.allocate([{ type: StunAttr.EvenPort, value: Buffer.from([0x80, 0, 0, 0]) }]))
        .code,
    ).toBe(420);
    expect(
      (
        await turn.allocate([
          { type: StunAttr.RequestedAddressFamily, value: Buffer.from([2, 0, 0, 0]) },
        ])
      ).code,
    ).toBe(440);
    expect((await turn.allocate()).ok).toBe(true);
    // One allocation per 5-tuple.
    expect((await turn.allocate()).code).toBe(437);
    // Multicast is never a peer; loopback is only because this relay is on loopback.
    expect((await turn.permit({ address: '224.0.0.251', port: 5353 })).code).toBe(403);
    expect((await turn.bindChannel(0x3fff, { address: '127.0.0.1', port: 9 })).code).toBe(400);
  });

  it('attributes appended after MESSAGE-INTEGRITY count for nothing', async () => {
    const server = await serve();
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    // A genuine Refresh asks for the default lifetime; an attacker on the path appends LIFETIME 0.
    const refreshed = await turn.request(StunMethod.Refresh, [], undefined, [
      { type: StunAttr.Lifetime, value: Buffer.alloc(4) },
    ]);
    expect(refreshed.ok).toBe(true);
    expect(lifetimeOf(refreshed)).toBe(600);
    expect(server.allocationCount()).toBe(1);
  });

  it("never relays into the server's own port", async () => {
    // A relay on loopback would otherwise let a client loop TURN into the server itself.
    const server = await serve();
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    expect((await turn.permit(server.address)).ok).toBe(true);
    const looped = handled.next();
    turn.sendTo(
      server.address,
      Buffer.from([0x00, 0x03, 0x00, 0x00, 0x21, 0x12, 0xa4, 0x42, ...Array<number>(12).fill(7)]),
    );
    expect(await looped).toEqual(['own-socket']);
    expect(server.allocationCount()).toBe(1);
  });

  it('port 0 is nowhere to send: a channel to it is refused, data for it dropped', async () => {
    const turn = await client(await serve(), 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    const remote = await peer();
    const nowhere = { address: remote.address.address, port: 0 };
    // A permission is for the address: the port it comes with means nothing.
    expect((await turn.permit(nowhere)).ok).toBe(true);

    expect((await turn.bindChannel(0x4001, nowhere)).code).toBe(400);
    const outcomes = handled.next(3);
    const relayed = remote.received.next();
    turn.sendOnChannel(0x4001, Buffer.from('nowhere'));
    turn.sendTo(nowhere, Buffer.from('nowhere'));
    turn.sendTo(remote.address, Buffer.from('still serving'));
    expect(await outcomes).toEqual(['no-channel', 'malformed', 'relayed']);
    expect((await relayed).map(String)).toEqual(['still serving']);
  });

  it('drops what a peer sends too large to be framed for the client, as data or on a channel', async () => {
    const server = await serve();
    const turn = await client(server, 'user-a1');
    const relayed = relayedAddress(await turn.allocate())!;
    const remote = await peer();
    expect((await turn.permit(remote.address)).ok).toBe(true);
    const internals = server as unknown as {
      allocations: Map<string, { socket: Socket }>;
      send(data: Buffer): void;
    };

    /**
     * What becomes of peer data of these sizes, and how large it leaves for the client. It never
     * touches the network: the largest datagram a machine sends is its own setting.
     */
    async function fromPeer(
      sizes: readonly number[],
    ): Promise<{ outcomes: TTurnDatagramOutcome[]; framed: number[] }> {
      const outcomes = handled.next(sizes.length);
      const send = vi.spyOn(internals, 'send').mockImplementation(() => undefined);
      const [allocation] = internals.allocations.values();
      for (const size of sizes) {
        allocation!.socket.emit('message', Buffer.alloc(size), remote.address);
      }
      const framed = send.mock.calls.map(([data]) => data.length);
      send.mockRestore();
      return { outcomes: await outcomes, framed };
    }

    const largestFits = { outcomes: ['relayed', 'too-large', 'too-large'], framed: [65_504] };
    expect(await fromPeer([65_460, 65_461, 65_507])).toEqual(largestFits);
    expect((await turn.bindChannel(0x4001, remote.address)).ok).toBe(true);
    expect(await fromPeer([65_500, 65_501, 65_507])).toEqual(largestFits);

    const arrived = turn.data.next();
    remote.send(relayed, Buffer.from('still serving'));
    expect((await arrived).map((data) => String(data.payload))).toEqual(['still serving']);
  });

  it('tells onError of a send towards a peer that fails, from an indication or a channel', async () => {
    const errors = new Arrivals<Error>();
    const server = await serve({ onError: (error) => errors.add(error) });
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    const remote = await peer();
    expect((await turn.bindChannel(0x4001, remote.address)).ok).toBe(true);
    const { allocations } = server as unknown as { allocations: Map<string, { socket: Socket }> };
    const [allocation] = allocations.values();
    const failure = new Error('no route to the peer');
    vi.spyOn(
      allocation!.socket as unknown as {
        send(data: Buffer, port: number, address: string, done?: (error: Error) => void): void;
      },
      'send',
    ).mockImplementation((_data, _port, _address, done) => done?.(failure));

    const failed = errors.next(2);
    const outcomes = handled.next(2);
    turn.sendTo(remote.address, Buffer.from('indicated'));
    turn.sendOnChannel(0x4001, Buffer.from('on a channel'));
    expect(await outcomes).toEqual(['relayed', 'relayed']);
    expect(await failed).toEqual([failure, failure]);
  });

  it('private and link-local peers can be ruled out; they are allowed by default', async () => {
    const lan = { address: '192.168.1.20', port: 5000 };
    const open = await client(await serve(), 'user-a1');
    expect((await open.allocate()).ok).toBe(true);
    expect((await open.permit(lan)).ok).toBe(true);

    const closed = await client(await serve({ allowPrivatePeers: false }), 'user-a1');
    expect((await closed.allocate()).ok).toBe(true);
    for (const address of ['10.0.0.5', '172.16.4.4', '192.168.1.20', '169.254.1.1', '100.64.0.9']) {
      expect((await closed.permit({ address, port: 5000 })).code).toBe(403);
      expect((await closed.bindChannel(0x4002, { address, port: 5000 })).code).toBe(403);
    }
    expect((await closed.permit({ address: '203.0.113.9', port: 5000 })).ok).toBe(true);
  });

  it('an unknown username or a wrong password gets no allocation', async () => {
    const server = await serve();
    expect((await (await client(server, 'nobody')).allocate()).code).toBe(401);
    expect((await (await client(server, 'user-a1', 'wrong')).allocate()).code).toBe(401);
    expect(server.allocationCount()).toBe(0);
  });
});

describe('TURN server — requests nobody authenticated', () => {
  function allocateRequest(padding: number): Buffer {
    return encodeStun(StunMethod.Allocate, StunClass.Request, randomBytes(12), [
      { type: StunAttr.RequestedTransport, value: Buffer.from([17, 0, 0, 0]) },
      ...(padding > 0 ? [{ type: 0x8022, value: Buffer.alloc(padding, 0x61) }] : []),
    ]);
  }

  it('are never answered with more than they carry: the relay cannot amplify a forged source', async () => {
    const server = await serve();
    const source = await peer();
    const answered = source.received.next();
    // A bare request is smaller than any challenge: it goes unanswered.
    const bareBinding = encodeStun(StunMethod.Binding, StunClass.Request, randomBytes(12), [], {
      fingerprint: false,
    });
    const bare = handled.next(2);
    source.send(server.address, allocateRequest(0));
    source.send(server.address, bareBinding);
    expect(await bare).toEqual(['would-amplify', 'would-amplify']);
    expect(server.unauthenticatedSourceCount).toBe(0);

    // One the size a WebRTC client sends gets its challenge, no larger than itself.
    const sized = allocateRequest(20);
    source.send(server.address, sized);
    const [raw] = await answered;
    const answer = decodeStun(raw!)!;
    expect(answer.transactionId).toEqual(decodeStun(sized)!.transactionId);
    expect(raw!.length).toBeLessThanOrEqual(sized.length);
    expect(readErrorCode(attribute(answer, StunAttr.ErrorCode))).toBe(401);
    expect(server.unauthenticatedSourceCount).toBe(1);
  });

  it('globally bounds challenge work even when the response cannot fit the request', async () => {
    const server = await serve({
      unauthenticatedLimits: { perSourcePerSecond: 100, totalPerSecond: 2 },
    });
    const nonce = vi.spyOn(
      server as unknown as { nonce(client: { address: string; port: number }): string },
      'nonce',
    );
    const source = await peer();
    const bare = handled.next(10);
    for (let i = 0; i < 10; i += 1) source.send(server.address, allocateRequest(0));
    expect(await bare).toEqual(Array(10).fill('would-amplify'));
    expect(nonce).not.toHaveBeenCalled();
    expect(server.unauthenticatedSourceCount).toBe(0);
  });

  it('does not let a saturated source consume the global challenge budget', async () => {
    const server = await serve({
      unauthenticatedLimits: { perSourcePerSecond: 1, totalPerSecond: 2 },
    });
    const internals = server as unknown as {
      challenge(
        request: ReturnType<typeof decodeStun>,
        to: { address: string; port: number },
        code: 401,
      ): void;
      nonce(client: { address: string; port: number }): string;
      send(bytes: Buffer, to: { address: string; port: number }): void;
    };
    const request = decodeStun(allocateRequest(20));
    const undersized = decodeStun(allocateRequest(0));
    if (!request) throw new Error('expected a valid allocate request');
    if (!undersized) throw new Error('expected a valid undersized allocate request');
    const nonce = vi.spyOn(internals, 'nonce');
    vi.spyOn(internals, 'send').mockImplementation(() => undefined);
    for (let index = 0; index < 10; index += 1) {
      internals.challenge(undersized, { address: '192.0.2.3', port: 1000 + index }, 401);
    }
    internals.challenge(request, { address: '192.0.2.1', port: 1000 }, 401);
    internals.challenge(request, { address: '192.0.2.1', port: 1001 }, 401);
    internals.challenge(request, { address: '192.0.2.2', port: 1000 }, 401);
    expect(nonce).toHaveBeenCalledTimes(2);
  });

  it('are answered at a limited rate per source address and in all; the rest are dropped', async () => {
    /** Ten requests from a socket of their own: the first are answered, the rest dropped. */
    async function burst(
      server: TurnServer,
      answered: number,
      dropped: TTurnDatagramOutcome,
    ): Promise<void> {
      const source = await peer();
      const answers = source.received.next(answered);
      const outcomes = handled.next(10);
      for (let i = 0; i < 10; i += 1) source.send(server.address, allocateRequest(40));
      expect(await outcomes).toEqual(
        Array(10).fill('answered', 0, answered).fill(dropped, answered),
      );
      await answers;
    }
    // Every burst comes from 127.0.0.1, one source address whatever its port.
    const perSource = await serve({
      unauthenticatedLimits: { perSourcePerSecond: 3, totalPerSecond: 100 },
    });
    const nonce = vi.spyOn(
      perSource as unknown as { nonce(client: { address: string; port: number }): string },
      'nonce',
    );
    await burst(perSource, 3, 'source-rate');
    await burst(perSource, 0, 'source-rate');
    expect(nonce).toHaveBeenCalledTimes(3);

    const inAll = await serve({
      unauthenticatedLimits: { perSourcePerSecond: 100, totalPerSecond: 4 },
    });
    await burst(inAll, 4, 'total-rate');
  });
});

describe('TURN server — a clock that steps back', () => {
  it('drains no budget: unauthenticated answers and relayed data go on', async () => {
    let now = NOW;
    const server = await serve({
      now: () => now,
      quotas: { bytesPerSecondPerOwner: 1_000 },
      unauthenticatedLimits: { perSourcePerSecond: 3, totalPerSecond: 3 },
    });
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    const remote = await peer();
    expect((await turn.permit(remote.address)).ok).toBe(true);

    now -= 60 * 60 * 1000;
    const relayed = remote.received.next();
    turn.sendTo(remote.address, Buffer.alloc(400, 1));
    await relayed;
    now += 2_000;
    // A new client still gets its challenge, and so an allocation.
    expect((await (await client(server, 'user-b1')).allocate()).ok).toBe(true);
  });
});

describe('TURN server — quotas', () => {
  it('allocations per owner, and in all', async () => {
    const server = await serve({ quotas: { allocationsPerOwner: 2, totalAllocations: 3 } });
    for (const name of ['user-a1', 'user-a2']) {
      expect((await (await client(server, name)).allocate()).ok).toBe(true);
    }
    expect((await (await client(server, 'user-a3')).allocate()).code).toBe(486);
    expect((await (await client(server, 'user-b1')).allocate()).ok).toBe(true);
    expect((await (await client(server, 'user-c1')).allocate()).code).toBe(508);
    expect(server.allocationCount('a')).toBe(2);
  });

  it('relayed bytes per owner per second: what exceeds the budget is dropped', async () => {
    let now = NOW;
    const server = await serve({ now: () => now, quotas: { bytesPerSecondPerOwner: 1_000 } });
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    const remote = await peer();
    expect((await turn.permit(remote.address)).ok).toBe(true);
    const relayed = remote.received.next(3);
    const outcomes = handled.next(10);
    for (let i = 0; i < 10; i += 1) turn.sendTo(remote.address, Buffer.alloc(400, i));
    expect(await outcomes).toEqual(Array(10).fill('relayed', 0, 2).fill('byte-quota', 2));

    // A second later there is budget again, and nothing dropped before comes with it.
    now += 1_000;
    turn.sendTo(remote.address, Buffer.alloc(400, 10));
    expect((await relayed).map((data) => data[0])).toEqual([0, 1, 10]);
  });

  it('lifetime: a grant never exceeds the quota, and an allocation never outlives its age limit', async () => {
    let now = NOW;
    const server = await serve({
      now: () => now,
      quotas: { maxLifetimeSeconds: 60, maxAllocationAgeMs: 90_000 },
    });
    const turn = await client(server, 'user-a1');
    const allocated = await turn.allocate([
      { type: StunAttr.Lifetime, value: Buffer.from([0, 0, 0x0e, 0x10]) },
    ]);
    expect(lifetimeOf(allocated)).toBe(60);
    now += 50_000;
    // 40 s of age are left; the refresh grants no more.
    expect(lifetimeOf(await turn.refresh(3600))).toBe(40);
    now += 41_000;
    // Expired: refreshing now finds nothing of its own.
    expect((await turn.refresh(3600)).ok).toBe(false);
    expect(server.allocationCount()).toBe(0);
  });

  it('retain: an owner no longer named loses its allocations and cannot allocate again', async () => {
    const server = await serve();
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    server.retain(new Set(['b']));
    expect(server.allocationCount()).toBe(0);
    expect((await (await client(server, 'user-a2')).allocate()).code).toBe(403);
  });
});

describe('TURN server — what an observer is told', () => {
  it('names why each datagram went nowhere', async () => {
    const server = await serve();
    const stranger = await peer();
    const turn = await client(server, 'user-a1');
    expect((await turn.allocate()).ok).toBe(true);
    const indication = (method: number): Buffer =>
      encodeStun(method, StunClass.Indication, randomBytes(12), []);

    const strangers = handled.next(3);
    stranger.send(server.address, Buffer.alloc(20));
    stranger.send(server.address, indication(StunMethod.Binding));
    stranger.send(server.address, indication(StunMethod.Send));
    expect(await strangers).toEqual(['malformed', 'unsupported', 'no-allocation']);

    const unbound = handled.next();
    turn.sendOnChannel(0x4001, Buffer.from('early'));
    expect(await unbound).toEqual(['no-channel']);
  });

  it('an observer that throws stops nothing; its error goes to onError', async () => {
    const thrown = new Error('observer');
    const errors = new Arrivals<Error>();
    const server = await serve({
      onDatagram: () => {
        throw thrown;
      },
      onError: (error) => errors.add(error),
    });
    const turn = await client(server, 'user-a1');
    const allocated = await turn.allocate();
    const remote = await peer();
    expect((await turn.permit(remote.address)).ok).toBe(true);

    const failed = errors.next(2);
    const atPeer = remote.received.next();
    const atClient = turn.data.next();
    turn.sendTo(remote.address, Buffer.from('to peer'));
    remote.send(relayedAddress(allocated)!, Buffer.from('to client'));
    expect((await atPeer).map(String)).toEqual(['to peer']);
    expect((await atClient).map((data) => String(data.payload))).toEqual(['to client']);
    expect(await failed).toEqual([thrown, thrown]);
  });
});

describe('TURN server — a bind that fails says why', () => {
  it('the port is taken', async () => {
    const holder = createSocket('udp4');
    closers.push(() => holder.close());
    await new Promise<void>((resolve) => holder.bind(0, '127.0.0.1', resolve));
    const { port } = holder.address();
    const started = serve({ port });
    await expect(started).rejects.toThrow(`UDP 127.0.0.1:${port}: the port is taken`);
    await expect(started).rejects.toHaveProperty('cause.code', 'EADDRINUSE');
  });
});
