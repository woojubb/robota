import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
import { connect, createServer, type AddressInfo } from 'node:net';
import { hostname } from 'node:os';

import {
  RENDEZVOUS_EPOCH_MS,
  derivePairRendezvous,
  rendezvousEpoch,
  startDeviceHandshake,
  type IPairRendezvous,
} from '@robota-sdk/agent-remote-pairing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import { DeviceMeshNode, type IDeviceMeshLink } from '../device-mesh-node.js';
import { DiscoveringMeshRelay } from '../discovering-mesh-relay.js';
import {
  addressCacheSource,
  createInMemoryMeshAddressCache,
  type IMeshAddressCache,
  type IMeshCandidate,
  type IMeshCandidateSource,
  type IMeshPeerRoute,
} from '../mesh-discovery.js';
import {
  lanAddressOf,
  lanPresenceProof,
  startMeshLanListener,
  type IMeshLanListener,
} from '../mesh-lan-listener.js';
import {
  MESH_MDNS_SERVICE,
  MeshMdns,
  createInMemoryMdnsBus,
  type IInMemoryMdnsBus,
  type IMdnsPacket,
} from '../mesh-mdns.js';
import { createInMemoryMeshRelayHub, type IMeshRelay } from '../mesh-relay.js';
import { MeshPeerLink } from '../mesh-peer-link.js';
import { RtcPeer } from '../rtc-peer.js';
import {
  ALL_CAPABILITIES,
  buildMeshWorld,
  type IMeshTestDevice,
  type IMeshTestWorld,
} from './mesh-fixtures.js';

import type { IWebSocketLike } from '../ws-signaling-client.js';

// A name no announcement can contain by chance, whatever this machine is called.
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  hostname: () => 'name-of-this-machine',
}));

/** The clock of every relay, node and list here. Half past, so no topic is about to rotate. */
const NOW = Date.UTC(2026, 0, 15, 12, 30);
const now = (): number => NOW;
/** Every deadline of the product: too long to decide a case unless the case itself moves time. */
const DEADLINE_MS = 60_000;
const LOCAL = '127.0.0.1';

let world: IMeshTestWorld;
let stranger: IMeshTestWorld;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  world = await buildMeshWorld(NOW);
  // Another roster under another signing key: none of its devices is on `world`'s lists.
  stranger = await buildMeshWorld(NOW);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function routeOf(own: IMeshTestDevice, peer: IMeshTestDevice): Promise<IMeshPeerRoute> {
  const rendezvous = await derivePairRendezvous(testIdentity, {
    ownKaPrivateKey: own.ka.privateKey,
    own: own.cert,
    peerDeviceId: peer.cert.deviceId,
    lists: world.identity(own),
  });
  const topics = await rendezvous.relayInbox();
  return { deviceId: peer.cert.deviceId, ...topics, rendezvous };
}

/** Where `own` reaches `peer` on the local network. */
async function lanTopicTo(own: IMeshTestDevice, peer: IMeshTestDevice): Promise<string> {
  const { rendezvous } = await routeOf(own, peer);
  const tag = await rendezvous.tag('lan-inbox', 'outbound', rendezvousEpoch(NOW));
  return Buffer.from(tag).toString('base64url');
}

/** The next packet answered on `bus` that `matches`. */
function answered(
  bus: IInMemoryMdnsBus,
  matches: (packet: IMdnsPacket) => boolean = () => true,
): Promise<IMdnsPacket> {
  const ear = bus.transport('10.0.0.250');
  cleanups.push(() => ear.destroy());
  return new Promise((resolve) =>
    ear.on('response', (packet) => {
      if (matches(packet)) resolve(packet);
    }),
  );
}

function mdnsOn(
  bus: IInMemoryMdnsBus,
  address: string,
  clock: () => number = now,
  lookupTimeoutMs = 300,
): MeshMdns {
  const mdns = new MeshMdns({
    createTransport: () => bus.transport(address),
    addresses: () => [address],
    lookupTimeoutMs,
    minAnswerIntervalMs: 0,
    now: clock,
  });
  cleanups.push(() => mdns.close());
  return mdns;
}

function lookup(mdns: MeshMdns, route: IMeshPeerRoute): Promise<readonly IMeshCandidate[]> {
  return mdns.candidates(route, new AbortController().signal);
}

const ptrs = (packet: IMdnsPacket) => (packet.answers ?? []).filter((r) => r.type === 'PTR');

function fakeRoute(index: number): IMeshPeerRoute {
  const tag = (): Promise<Uint8Array> => {
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    return Promise.resolve(bytes);
  };
  return {
    deviceId: `device-${index}`,
    inbound: `in-${index}`,
    outbound: `out-${index}`,
    rendezvous: { tag } as unknown as IPairRendezvous,
  };
}

describe('mDNS announcement', () => {
  it('names neither the product, nor a device, nor the machine', async () => {
    const bus = createInMemoryMdnsBus();
    const mdns = mdnsOn(bus, '10.0.0.1');
    await mdns.advertise(
      [await routeOf(world.low, world.high), await routeOf(world.low, world.third)],
      4242,
    );

    const announced = JSON.stringify(bus.responses).toLowerCase();
    expect(announced).not.toContain('agent');
    for (const device of [world.low, world.high, world.third]) {
      expect(announced).not.toContain(device.cert.deviceId.toLowerCase());
      expect(announced).not.toContain(device.cert.name.toLowerCase());
    }
    expect(announced).not.toContain(hostname().toLowerCase());
    expect(MESH_MDNS_SERVICE.toLowerCase()).not.toContain('agent');
    for (const ptr of ptrs(bus.responses[0]!)) {
      expect(ptr.name).toBe(MESH_MDNS_SERVICE);
      expect(ptr.data).toMatch(
        new RegExp(`^[0-9a-f]{32}\\.${MESH_MDNS_SERVICE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
      );
    }
  });

  it('pads the instance count, so the answer does not tell how many devices there are', async () => {
    const counts: number[] = [];
    for (const peers of [0, 1, 2, 7, 8, 9]) {
      const bus = createInMemoryMdnsBus();
      const mdns = mdnsOn(bus, '10.0.0.1');
      await mdns.advertise(
        Array.from({ length: peers }, (_, i) => fakeRoute(i)),
        4242,
      );
      counts.push(ptrs(bus.responses[0]!).length);
    }
    expect(counts).toEqual([8, 8, 8, 8, 8, 16]);
  });

  it('changes every name each epoch', async () => {
    let clock = NOW;
    const bus = createInMemoryMdnsBus();
    const mdns = mdnsOn(bus, '10.0.0.1', () => clock);
    const route = await routeOf(world.low, world.high);
    await mdns.advertise([route], 4242);
    clock += RENDEZVOUS_EPOCH_MS;
    await mdns.advertise([route], 4242);
    const [first, second] = bus.responses.map((packet) => JSON.stringify(packet));
    const names = (json: string | undefined) => new Set(json?.match(/[0-9a-f]{32}/g));
    const overlap = [...names(first)].filter((name) => names(second).has(name));
    expect(overlap).toEqual([]);
  });
});

describe('mDNS announcement within one epoch', () => {
  it('keeps its padding, so two answers from one epoch do not single out the real names', async () => {
    const bus = createInMemoryMdnsBus();
    const mdns = mdnsOn(bus, '10.0.0.1');
    const toHigh = await routeOf(world.low, world.high);
    await mdns.advertise([toHigh], 4242);
    await mdns.advertise([toHigh], 4242);
    // Nothing changed: nothing is announced again.
    expect(bus.responses).toHaveLength(1);
    await mdns.advertise([toHigh, await routeOf(world.low, world.third)], 4242);
    expect(bus.responses).toHaveLength(2);
    const names = (packet: IMdnsPacket) => new Set(ptrs(packet).map((r) => String(r.data)));
    const [first, second] = bus.responses.map(names);
    const common = [...first!].filter((name) => second!.has(name));
    // One real name is common to both; the rest of the common names are padding.
    expect(common.length).toBe(7);
  });

  it('answers a flood of queries once at once, and once more for the rest', async () => {
    vi.useFakeTimers({ now: NOW });
    const bus = createInMemoryMdnsBus();
    const mdns = new MeshMdns({
      createTransport: () => bus.transport('10.0.0.1'),
      addresses: () => ['10.0.0.1'],
      minAnswerIntervalMs: 500,
    });
    cleanups.push(() => mdns.close());
    await mdns.advertise([await routeOf(world.low, world.high)], 4242);
    const flooder = bus.transport('10.0.0.9');
    cleanups.push(() => flooder.destroy());
    for (let i = 0; i < 50; i += 1) {
      flooder.query({ questions: [{ name: MESH_MDNS_SERVICE, type: 'PTR' }] });
    }
    await vi.advanceTimersByTimeAsync(499);
    // The announcement, and one answer so far.
    expect(bus.responses).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bus.responses).toHaveLength(3);
  });
});

describe('mDNS lookup', () => {
  it('finds the peer at the address that answered, in the adjacent epochs too, and nothing two epochs away', async () => {
    const bus = createInMemoryMdnsBus();
    await mdnsOn(bus, '10.0.0.1').advertise([await routeOf(world.low, world.high)], 4242);
    const toLow = await routeOf(world.high, world.low);

    for (const skew of [-1, 0, 1]) {
      const high = mdnsOn(bus, '10.0.0.2', () => NOW + skew * RENDEZVOUS_EPOCH_MS);
      await expect(lookup(high, toLow)).resolves.toEqual([{ host: '10.0.0.1', port: 4242 }]);
    }
    const far = mdnsOn(bus, '10.0.0.2', () => NOW + 2 * RENDEZVOUS_EPOCH_MS);
    await expect(lookup(far, toLow)).resolves.toEqual([]);
  });

  it('keeps the directions apart: a device does not find its own announcement, and another pair finds nothing', async () => {
    const bus = createInMemoryMdnsBus();
    const low = mdnsOn(bus, '10.0.0.1');
    await low.advertise([await routeOf(world.low, world.high)], 4242);

    // low announces dir(low → high); looking up dir(high → low) finds no one, since high is silent.
    await expect(lookup(low, await routeOf(world.low, world.high))).resolves.toEqual([]);
    const third = mdnsOn(bus, '10.0.0.3');
    await expect(lookup(third, await routeOf(world.third, world.low))).resolves.toEqual([]);
  });

  it('keeps the peer’s own answer when another host answers first with the same names', async () => {
    const bus = createInMemoryMdnsBus();
    // The peer answers a little after the query, as a responder may.
    const peerTransport = bus.transport('10.0.0.1');
    const peer = new MeshMdns({
      createTransport: () => ({
        ...peerTransport,
        on: peerTransport.on.bind(peerTransport),
        respond: (packet) => setTimeout(() => peerTransport.respond(packet), 30),
      }),
      addresses: () => ['10.0.0.1'],
      minAnswerIntervalMs: 0,
      now,
    });
    cleanups.push(() => peer.close());
    const announcement = answered(bus);
    await peer.advertise([await routeOf(world.low, world.high)], 4242);
    // Another host replays the peer's names at once, pointing at a port of its own.
    const announced = await announcement;
    const replay = {
      answers: announced.answers ?? [],
      additionals: (announced.additionals ?? []).map((r) =>
        r.type === 'SRV' ? { ...r, data: { ...(r.data as object), port: 9999 } } : r,
      ),
    };
    const other = bus.transport('10.0.0.66');
    cleanups.push(() => other.destroy());
    // Answering again and again, each time with another port, does not fill the lookup either.
    other.on('query', () => {
      for (let port = 9000; port < 9010; port += 1) {
        other.respond({
          ...replay,
          additionals: replay.additionals.map((r) =>
            r.type === 'SRV' ? { ...r, data: { ...(r.data as object), port } } : r,
          ),
        });
      }
    });

    const found = await lookup(
      mdnsOn(bus, '10.0.0.2', now, 1_000),
      await routeOf(world.high, world.low),
    );
    expect(found).toContainEqual({ host: '10.0.0.1', port: 4242 });
    expect(found.filter((c) => c.host === '10.0.0.66').length).toBeLessThanOrEqual(2);
  });
});

/** A socket factory that records every frame this device sends on the local network. */
function recordingConnect(sent: string[]): (candidate: IMeshCandidate) => IWebSocketLike {
  return (candidate) => {
    const socket = new WebSocket(`ws://${candidate.host}:${candidate.port}`);
    return {
      get readyState() {
        return socket.readyState;
      },
      send(data: string) {
        sent.push(data);
        socket.send(data);
      },
      close() {
        socket.close();
      },
      on(event, handler) {
        socket.on(event, handler as never);
      },
    };
  };
}

interface ILanDevice {
  readonly node: DeviceMeshNode;
  readonly port: number;
  /** Once the device can be found: its endpoint holds its peers' topics. */
  readonly present: Promise<void>;
  readonly cache: IMeshAddressCache;
  readonly sent: string[];
}

async function lanDevice(
  device: IMeshTestDevice,
  options: {
    readonly bus?: IInMemoryMdnsBus;
    readonly relay?: IMeshRelay;
    readonly extraSources?: readonly IMeshCandidateSource[];
  } = {},
): Promise<ILanDevice> {
  const listener = await startMeshLanListener({ host: LOCAL });
  const cache = createInMemoryMeshAddressCache();
  const mdns = options.bus !== undefined ? mdnsOn(options.bus, LOCAL) : undefined;
  const sent: string[] = [];
  let holding!: () => void;
  const present = new Promise<void>((resolve) => (holding = resolve));
  const relay = new DiscoveringMeshRelay({
    ...(options.relay !== undefined ? { relay: options.relay } : {}),
    listener: {
      ...listener,
      setPresence: (topics) => {
        listener.setPresence(topics);
        holding();
      },
    },
    sources: [
      addressCacheSource(cache),
      ...(mdns !== undefined ? [mdns] : []),
      ...(options.extraSources ?? []),
    ],
    cache,
    ...(mdns !== undefined ? { advertisers: [mdns] } : {}),
    connect: recordingConnect(sent),
    probeTimeoutMs: DEADLINE_MS,
    sourceTimeoutMs: DEADLINE_MS,
    admissionTimeoutMs: DEADLINE_MS,
    now,
  });
  const node = new DeviceMeshNode({
    cryptoContext: testIdentity,
    identity: world.identity(device),
    sessionDescriptor: device.session,
    localPolicy: ALL_CAPABILITIES,
    relay,
    connectTimeoutMs: DEADLINE_MS,
    handshakeTimeoutMs: DEADLINE_MS,
    now,
  });
  cleanups.push(
    () => node.stop(),
    () => relay.close(),
  );
  return { node, port: listener.port, present, cache, sent };
}

/** Each device asks for the other; the link at each end. */
function linkBoth(low: ILanDevice, high: ILanDevice): Promise<[IDeviceMeshLink, IDeviceMeshLink]> {
  return Promise.all([
    low.node.connect(world.high.cert.deviceId, DEADLINE_MS),
    high.node.connect(world.low.cert.deviceId, DEADLINE_MS),
  ]);
}

function nextMessage(link: IDeviceMeshLink): Promise<string> {
  return new Promise((resolve) => {
    const off = link.onMessage((body) => {
      off();
      resolve(body);
    });
  });
}

/** A candidate source that offers `port` on this host for every peer. */
function planted(port: number): IMeshCandidateSource {
  return { candidates: () => Promise.resolve([{ host: LOCAL, port }]) };
}

/** An endpoint of the test's own; `serve` gets every connection to it. */
async function endpoint(serve: (socket: WebSocket) => void): Promise<number> {
  const server = new WebSocketServer({ host: LOCAL, port: 0 });
  server.on('connection', serve);
  await new Promise((resolve) => server.once('listening', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return (server.address() as AddressInfo).port;
}

describe('DiscoveringMeshRelay — the device mesh without a relay', () => {
  it('two devices find each other with mDNS, connect directly, and remember the address that worked', async () => {
    const bus = createInMemoryMdnsBus();
    const low = await lanDevice(world.low, { bus });
    const high = await lanDevice(world.high, { bus });
    await Promise.all([low.node.start(), high.node.start()]);

    const [atLow, atHigh] = await linkBoth(low, high);
    expect(atLow.admission.deviceId).toBe(world.high.cert.deviceId);
    const received = nextMessage(atHigh);
    atLow.send('over the local network');
    await expect(received).resolves.toBe('over the local network');

    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([{ host: LOCAL, port: high.port }]);
    expect(high.cache.recall(world.low.cert.deviceId)).toEqual([{ host: LOCAL, port: low.port }]);

    // What crossed the local network names no device and none of the relay's inbox topics.
    const routes = [await routeOf(world.low, world.high), await routeOf(world.high, world.low)];
    const wire = [...low.sent, ...high.sent].join('\n');
    expect(low.sent.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(wire).not.toContain(route.inbound);
      expect(wire).not.toContain(route.outbound);
    }
    for (const device of [world.low, world.high]) expect(wire).not.toContain(device.cert.deviceId);
  });

  it('tries the address cache first, past a stale entry, before any other source', async () => {
    const asked: string[] = [];
    const spy: IMeshCandidateSource = {
      candidates: (peer) => {
        asked.push(peer.deviceId);
        return Promise.resolve([]);
      },
    };
    const low = await lanDevice(world.low, { extraSources: [spy] });
    const high = await lanDevice(world.high);
    // What a stale address leads to now: it takes a connection and drops it.
    let turnedAway = 0;
    const stale = createServer((socket) => {
      turnedAway += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => stale.listen(0, LOCAL, resolve));
    cleanups.push(() => new Promise((resolve) => stale.close(resolve)));
    // Most recent first: the stale address is tried first and fails.
    low.cache.remember(world.high.cert.deviceId, { host: LOCAL, port: high.port });
    low.cache.remember(world.high.cert.deviceId, {
      host: LOCAL,
      port: (stale.address() as AddressInfo).port,
    });
    high.cache.remember(world.low.cert.deviceId, { host: LOCAL, port: low.port });
    // The peer is up before this device looks for it.
    await high.node.start();
    await high.present;
    await low.node.start();

    await linkBoth(low, high);
    expect(turnedAway).toBe(1);
    // Only for the third rostered device, which the cache knows nothing about.
    expect(asked).not.toContain(world.high.cert.deviceId);
    expect(asked).toContain(world.third.cert.deviceId);
    expect(low.cache.recall(world.high.cert.deviceId)[0]).toEqual({ host: LOCAL, port: high.port });
  });

  it('falls back to the relay when no candidate answers, and remembers no address for it', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = await lanDevice(world.low, { relay: hub.connect() });
    const high = await lanDevice(world.high, { relay: hub.connect() });
    await Promise.all([low.node.start(), high.node.start()]);

    await linkBoth(low, high);
    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([]);
    expect(low.sent).toEqual([]);
  });

  it('a revoked peer is no longer announced to, and its address is forgotten', async () => {
    const bus = createInMemoryMdnsBus();
    const low = await lanDevice(world.low, { bus });
    const toHigh = await routeOf(world.low, world.high);
    const tag = Buffer.from(
      (await toHigh.rendezvous.tag('mdns', 'outbound', rendezvousEpoch(NOW))).subarray(0, 16),
    ).toString('hex');
    const names = (packet: IMdnsPacket): boolean => JSON.stringify(packet).includes(tag);

    const announced = answered(bus);
    await low.node.start();
    expect(names(await announced)).toBe(true);
    low.cache.remember(world.high.cert.deviceId, { host: LOCAL, port: 1 });

    const withoutIt = answered(bus, (packet) => !names(packet));
    await low.node.refresh({
      identity: world.identity(world.low, { revocation: await world.revoking(world.high) }),
    });
    await withoutIt;
    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([]);
  });
});

describe('discovery grants nothing', () => {
  it('a candidate that leads to a device off the lists is refused, and not remembered', async () => {
    // The strongest discovery attacker: it knows the pair's local-network topics, holds them on its
    // own endpoint, and gets that endpoint offered as the peer's address.
    const attackerListener = await startMeshLanListener({ host: LOCAL });
    cleanups.push(() => attackerListener.close());
    attackerListener.setPresence([await lanTopicTo(world.low, world.high)]);

    const low = await lanDevice(world.low, { extraSources: [planted(attackerListener.port)] });
    const admitted: IDeviceMeshLink[] = [];
    low.node.onLink((link) => admitted.push(link));

    // The attacker answers as the peer, with a device of another roster.
    const toLow = new WebSocket(`ws://${LOCAL}:${low.port}`);
    await new Promise((resolve) => toLow.once('open', resolve));
    cleanups.push(() => toLow.close());
    const to = lanAddressOf(await lanTopicTo(world.high, world.low));
    const deliver = (data: object): void =>
      toLow.send(JSON.stringify({ type: 'message', to, data: { v: 1, from: instance, ...data } }));
    const instance = 'DDDDDDDDDDDDDDDDDDDDDD';
    const impostor = stranger.high;
    let rogue: MeshPeerLink | undefined;
    attackerListener.onMessage((_topic, data) => {
      const signal = data as { kind: string; from: string; cid: string; sdp?: string };
      if (signal.kind === 'hello') {
        deliver({ kind: 'hello' });
      } else if (signal.kind === 'offer') {
        rogue = new MeshPeerLink({
          role: 'answerer',
          createPeer: () => new RtcPeer(),
          sendSignal: (answer) => deliver({ to: signal.from, cid: signal.cid, ...answer }),
          startHandshake: (binding) =>
            startDeviceHandshake(testIdentity, {
              role: 'responder',
              identity: stranger.identity(impostor),
              sessionDescriptor: impostor.session,
              localFingerprint: binding.localFingerprint,
              remoteFingerprint: binding.remoteFingerprint,
              locality: 'another-host',
              localPolicy: ALL_CAPABILITIES,
              send: binding.send,
              timeoutMs: DEADLINE_MS,
              now,
            }),
          connectTimeoutMs: DEADLINE_MS,
          onAdmitted: () => undefined,
          onEnded: () => undefined,
        });
        cleanups.push(() => rogue?.close());
        rogue.onSignal({ kind: 'offer', sdp: signal.sdp! });
      } else if (signal.kind === 'ice') {
        rogue?.onSignal({ kind: 'ice', candidate: (data as { candidate: never }).candidate });
      }
    });

    await low.node.start();
    // The impostor got as far as the handshake over a real channel, and no further.
    await expect(low.node.connect(world.high.cert.deviceId, DEADLINE_MS)).rejects.toThrow(
      'during handshake as offerer',
    );
    expect(admitted).toEqual([]);
    // The attacker's endpoint carried the signals, and is still not remembered as the peer's.
    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([]);
  });
});

describe('a hostile endpoint cannot hold a pair off the relay', () => {
  it('an endpoint that echoes every probe is never used', async () => {
    let probed = 0;
    const echo = await endpoint((socket) =>
      socket.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as { to: string; nonce: string };
        probed += 1;
        socket.send(
          JSON.stringify({ type: 'present', to: frame.to, nonce: frame.nonce, proof: 'x' }),
        );
      }),
    );
    const hub = createInMemoryMeshRelayHub();
    const extraSources = [planted(echo)];
    const low = await lanDevice(world.low, { relay: hub.connect(), extraSources });
    const high = await lanDevice(world.high, { relay: hub.connect(), extraSources });
    await Promise.all([low.node.start(), high.node.start()]);

    await linkBoth(low, high);
    expect(probed).toBeGreaterThan(0);
    // It got probes, never a signal.
    expect(low.sent.filter((frame) => frame.includes('"message"'))).toEqual([]);
    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([]);
  });

  it('an endpoint that answers a probe with anything but the proof is dropped at once', async () => {
    // It sends the probe straight back: a frame for the address, of a type that is neither answer.
    let echo!: Promise<number>;
    const dropped = new Promise((resolve) => {
      echo = endpoint((socket) => {
        socket.on('message', (raw) => socket.send(String(raw)));
        socket.on('close', resolve);
      });
    });
    const low = await lanDevice(world.low, { extraSources: [planted(await echo)] });
    // No time passes, so the probe's deadline is not what drops it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await low.node.start();
    await dropped;
    expect(low.sent.filter((frame) => frame.includes('"message"'))).toEqual([]);
  });

  it('an endpoint that holds the topic but leads to no admission is set aside for the relay', async () => {
    // It knows the pair's topic and swallows everything sent to it.
    const sink = await startMeshLanListener({ host: LOCAL });
    cleanups.push(() => sink.close());
    sink.setPresence([await lanTopicTo(world.low, world.high)]);
    const swallowed = new Promise((resolve) => sink.onMessage(resolve));
    const hub = createInMemoryMeshRelayHub();
    const low = await lanDevice(world.low, {
      relay: hub.connect(),
      extraSources: [planted(sink.port)],
    });
    const high = await lanDevice(world.high, { relay: hub.connect() });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await low.node.start();
    await swallowed;
    vi.advanceTimersByTime(DEADLINE_MS);
    vi.useRealTimers();

    // Set aside: the relay carries the pair, and the sink is not remembered.
    await high.node.start();
    await linkBoth(low, high);
    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([]);
  });
});

describe('a proxy that forwards once', () => {
  it('cannot hold the pair off the relay by swallowing a later attempt', async () => {
    const hub = createInMemoryMeshRelayHub();
    const high = await lanDevice(world.high, { relay: hub.connect() });
    // A transparent proxy to the peer's real endpoint, which later starts swallowing what it gets.
    let swallow: (() => void) | undefined;
    const proxy = await endpoint((client) => {
      const upstream = new WebSocket(`ws://${LOCAL}:${high.port}`);
      const early: string[] = [];
      upstream.on('open', () => early.splice(0).forEach((frame) => upstream.send(frame)));
      upstream.on('message', (raw) => client.send(String(raw)));
      client.on('message', (raw) => {
        const frame = String(raw);
        if (swallow !== undefined && frame.includes('"message"')) swallow();
        else if (upstream.readyState === WebSocket.OPEN) upstream.send(frame);
        else early.push(frame);
      });
      client.on('close', () => upstream.close());
    });
    const low = await lanDevice(world.low, {
      relay: hub.connect(),
      extraSources: [planted(proxy)],
    });
    // The peer holds the pair's topic before this device probes through the proxy; otherwise the
    // probe finds nobody and the first connection goes over the relay instead.
    await high.node.start();
    await high.present;
    await low.node.start();

    // The first connection goes through the proxy and is admitted.
    const [first, atHigh] = await linkBoth(low, high);
    expect(low.cache.recall(world.high.cert.deviceId)).toEqual([{ host: LOCAL, port: proxy }]);

    // Now it swallows, and the connection ends: the next attempt's signals go nowhere through it.
    const swallowed = new Promise<void>((resolve) => (swallow = resolve));
    const ended = new Promise<void>((resolve) => atHigh.onClose(resolve));
    first.close();
    await ended;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const attempt = expect(low.node.connect(world.high.cert.deviceId)).rejects.toThrow('in time');
    await swallowed;
    vi.advanceTimersByTime(DEADLINE_MS);
    vi.useRealTimers();
    await attempt;

    const [second] = await linkBoth(low, high);
    expect(second).not.toBe(first);
  });
});

describe('the direct signaling endpoint', () => {
  it('delivers only to the topics it holds, and closes a connection that floods it', async () => {
    // The flood is counted per stretch of time, so no time passes here.
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const listener = await startMeshLanListener({ host: LOCAL });
    cleanups.push(() => listener.close());
    const held = 'H'.repeat(43);
    const other = 'O'.repeat(43);
    const nonce = 'N'.repeat(22);
    const probe = JSON.stringify({ type: 'probe', to: lanAddressOf(held), nonce });
    listener.setPresence([held]);
    const delivered: unknown[] = [];
    listener.onMessage((topic, data) => delivered.push([topic, data]));

    const socket = new WebSocket(`ws://${LOCAL}:${listener.port}`);
    cleanups.push(() => socket.close());
    const answers: unknown[] = [];
    // A connection is answered in order: past the proof, every frame before the probe was taken.
    const proven = new Promise<void>((resolve) =>
      socket.on('message', (raw) => {
        const answer = JSON.parse(String(raw)) as { type: string };
        answers.push(answer);
        if (answer.type === 'present') resolve();
      }),
    );
    await new Promise((resolve) => socket.once('open', resolve));
    // Frames are addressed by the topic's hash: the topic itself never crosses the network.
    socket.send(JSON.stringify({ type: 'message', to: lanAddressOf(held), data: { n: 1 } }));
    socket.send(JSON.stringify({ type: 'message', to: held, data: { n: 0 } }));
    socket.send(JSON.stringify({ type: 'message', to: lanAddressOf(other), data: { n: 2 } }));
    socket.send('not json');
    socket.send(JSON.stringify({ type: 'message', to: '__proto__', data: { n: 3 } }));
    socket.send(probe);
    await proven;
    expect(answers).toEqual([
      { type: 'absent', to: held },
      { type: 'absent', to: lanAddressOf(other) },
      { type: 'present', to: lanAddressOf(held), nonce, proof: lanPresenceProof(held, nonce) },
    ]);
    expect(delivered).toEqual([[held, { n: 1 }]]);

    const closed = new Promise((resolve) => socket.on('close', resolve));
    for (let i = 0; i < 200; i += 1) socket.send(probe);
    await closed;
  });

  it('closes although a connection to it never becomes a WebSocket', async () => {
    const listener = await startMeshLanListener({ host: LOCAL });
    const socket = connect(listener.port, LOCAL);
    cleanups.push(() => socket.destroy());
    const answer = new Promise((resolve) => socket.once('data', (data) => resolve(String(data))));
    const ended = new Promise((resolve) => socket.once('close', resolve));
    // The answer to the first request shows that the endpoint holds this connection, and has read
    // the start of a second request that never ends.
    socket.write('GET / HTTP/1.1\r\nHost: peer\r\n\r\nGET /');
    await expect(answer).resolves.toMatch(/^HTTP\/1\.1 426 /);

    await listener.close();
    await ended;
  });
});
