import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
/**
 * The device mesh through a TURN relay, on a network where no direct path works: every candidate
 * but a relayed one is dropped on the way (a symmetric NAT on both sides), and the connections are
 * told to use relay candidates only.
 */
import { createSocket } from 'node:dgram';
import { once } from 'node:events';

import {
  derivePairRendezvous,
  extractDtlsFingerprint,
  startDeviceHandshake,
} from '@robota-sdk/agent-remote-pairing';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  DeviceMeshNode,
  type IDeviceMeshLink,
  type IDeviceMeshNodeOptions,
} from '../device-mesh-node.js';
import { MeshLinkEndedError, MeshPeerLink } from '../mesh-peer-link.js';
import {
  createInMemoryMeshRelayHub,
  type IInMemoryMeshRelayHub,
  type IMeshRelay,
} from '../mesh-relay.js';
import {
  MeshRelayNeededError,
  MeshTurnRelay,
  meshRelayIceServers,
  type IMeshRelayEndpoint,
} from '../mesh-turn-relay.js';
import { RtcPeer } from '../rtc-peer.js';
import { TurnServer } from '../turn-server.js';
import { inProcessDataChannel, loopbackDataChannel } from './in-process-datachannel.js';
import {
  CLOSE_GRACE_MS,
  CONNECT_MS,
  holdClock,
  nextMessage,
  nextRefusal,
  pass,
  releaseClock,
} from './mesh-clock.js';
import {
  ALL_CAPABILITIES,
  buildMeshWorld,
  type IMeshTestDevice,
  type IMeshTestWorld,
} from './mesh-fixtures.js';

import type { IDataChannelModule, INdcPeerConnection } from '../datachannel-loader.js';

const OTHER_FINGERPRINT = Array.from({ length: 32 }, () => 'AB').join(':');

let world: IMeshTestWorld;
const nodes: DeviceMeshNode[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  world = await buildMeshWorld();
});

beforeEach(holdClock);

afterEach(async () => {
  for (const node of nodes.splice(0)) node.stop();
  releaseClock();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Every candidate crossing the signaling path, and whether it was relayed. */
interface INatLog {
  readonly candidates: string[];
  /** An answer was sent: once it is delivered, both ends are trying to connect. */
  readonly answered: Promise<void>;
  readonly answer: () => void;
}

function natLog(): INatLog {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  return { candidates: [], answered, answer };
}

/** A relay client behind a symmetric NAT: only relayed candidates ever reach the peer. */
function behindSymmetricNat(relay: IMeshRelay, log: INatLog): IMeshRelay {
  return {
    ...relay,
    declarePresence: (topics) => relay.declarePresence(topics),
    onMessage: (handler) => relay.onMessage(handler),
    onAbsent: (handler) => relay.onAbsent(handler),
    close: () => relay.close(),
    send: (topic, data) => {
      const signal = data as { kind?: string; sdp?: string; candidate?: { candidate: string } };
      if (signal.kind === 'ice') {
        const candidate = signal.candidate?.candidate ?? '';
        log.candidates.push(candidate);
        if (!/ typ relay/.test(candidate)) return;
      }
      if (signal.kind === 'answer') log.answer();
      if ((signal.kind === 'offer' || signal.kind === 'answer') && signal.sdp !== undefined) {
        const sdp = signal.sdp
          .split('\r\n')
          .filter((line) => !line.startsWith('a=candidate') || / typ relay/.test(line))
          .join('\r\n');
        relay.send(topic, { ...signal, sdp });
        return;
      }
      relay.send(topic, data);
    },
  };
}

/** The WebRTC module, recording each connection's own fingerprint and the one its DTLS verified. */
function recordingDataChannel(): {
  readonly load: () => IDataChannelModule;
  readonly local: Set<string>;
  readonly verified: Set<string>;
} {
  const real = loopbackDataChannel();
  const local = new Set<string>();
  const verified = new Set<string>();
  const Recorded = function (
    name: string,
    config: ConstructorParameters<IDataChannelModule['PeerConnection']>[1],
  ) {
    const pc = new real.PeerConnection(name, config);
    // Native methods are read-only and need their own receiver: delegate rather than patch.
    const recorded: INdcPeerConnection = {
      close: () => pc.close(),
      setLocalDescription: (type) => pc.setLocalDescription(type),
      setRemoteDescription: (sdp, type) => pc.setRemoteDescription(sdp, type),
      localDescription: () => pc.localDescription(),
      remoteFingerprint: () => {
        const fingerprint = pc.remoteFingerprint();
        if (fingerprint.value.length > 0) verified.add(fingerprint.value.toLowerCase());
        return fingerprint;
      },
      addRemoteCandidate: (candidate, mid) => pc.addRemoteCandidate(candidate, mid),
      createDataChannel: (label) => pc.createDataChannel(label),
      state: () => pc.state(),
      onLocalDescription: (callback) =>
        pc.onLocalDescription((sdp, type) => {
          local.add(extractDtlsFingerprint(sdp).toLowerCase());
          callback(sdp, type);
        }),
      onLocalCandidate: (callback) => pc.onLocalCandidate(callback),
      onStateChange: (callback) => pc.onStateChange(callback),
      onDataChannel: (callback) => pc.onDataChannel(callback),
    };
    return recorded;
  } as unknown as IDataChannelModule['PeerConnection'];
  return { load: () => ({ PeerConnection: Recorded }), local, verified };
}

async function pairOf(own: IMeshTestDevice, peer: IMeshTestDevice) {
  return derivePairRendezvous(testIdentity, {
    ownKaPrivateKey: own.ka.privateKey,
    own: own.cert,
    peerDeviceId: peer.cert.deviceId,
    lists: world.identity(own),
  });
}

/** The embedded relay on `host`, serving the other two devices. */
async function embeddedRelay(host: IMeshTestDevice): Promise<MeshTurnRelay> {
  const relay = await MeshTurnRelay.start({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => relay.close());
  const others = [world.low, world.high, world.third].filter((d) => d !== host);
  relay.declarePeers(
    await Promise.all(
      others.map(async (d) => ({ deviceId: d.cert.deviceId, rendezvous: await pairOf(host, d) })),
    ),
  );
  return relay;
}

function advertising(
  device: IMeshTestDevice,
  endpoint: IMeshRelayEndpoint,
): (
  peers: readonly unknown[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, readonly IMeshRelayEndpoint[]>> {
  return () => Promise.resolve(new Map([[device.cert.deviceId, [endpoint]]]));
}

function node(
  hub: IInMemoryMeshRelayHub,
  device: IMeshTestDevice,
  log: INatLog,
  over: Partial<IDeviceMeshNodeOptions> = {},
): DeviceMeshNode {
  const created = new DeviceMeshNode({
    cryptoContext: testIdentity,
    identity: world.identity(device),
    sessionDescriptor: device.session,
    localPolicy: ALL_CAPABILITIES,
    relay: behindSymmetricNat(hub.connect(), log),
    loadDataChannel: loopbackDataChannel,
    ...over,
  });
  nodes.push(created);
  return created;
}

describe('DeviceMeshNode — through the embedded TURN relay behind symmetric NATs', () => {
  it('two devices connect only through the relay a third device runs; DTLS stays end to end', async () => {
    const hub = createInMemoryMeshRelayHub();
    const relay = await embeddedRelay(world.third);
    const log = natLog();
    const atLowPc = recordingDataChannel();
    const atHighPc = recordingDataChannel();
    const relays = { advertised: advertising(world.third, relay.endpoint), relayOnly: true };
    const low = node(hub, world.low, log, { relays, loadDataChannel: atLowPc.load });
    const high = node(hub, world.high, log, { relays, loadDataChannel: atHighPc.load });
    await Promise.all([low.start(), high.start()]);

    const [atLow, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);

    expect(atLow.admission.deviceId).toBe(world.high.cert.deviceId);
    expect(atHigh.admission.deviceId).toBe(world.low.cert.deviceId);
    const toHigh = nextMessage(atHigh);
    atLow.send('relayed hello');
    await expect(toHigh).resolves.toBe('relayed hello');

    // The only way across was the relay, and each device held an allocation on it.
    expect(log.candidates.length).toBeGreaterThan(0);
    expect(log.candidates.every((c) => / typ relay /.test(c))).toBe(true);
    expect(relay.allocationCount(world.low.cert.deviceId)).toBeGreaterThan(0);
    expect(relay.allocationCount(world.high.cert.deviceId)).toBeGreaterThan(0);
    // Channel binding: the certificate each side's DTLS verified is the one the other side made,
    // so the relay terminated nothing.
    expect(atLowPc.verified.size).toBeGreaterThan(0);
    for (const fingerprint of atLowPc.verified) expect(atHighPc.local).toContain(fingerprint);
    for (const fingerprint of atHighPc.verified) expect(atLowPc.local).toContain(fingerprint);
  });

  it("through the relay, another rostered device reaching the pair's inbox is still refused by the handshake", async () => {
    const hub = createInMemoryMeshRelayHub();
    // low runs the relay; high and the impostor (third) are both its peers.
    const relay = await embeddedRelay(world.low);
    const log = natLog();
    const high = node(hub, world.high, log, {
      relays: { advertised: advertising(world.low, relay.endpoint), relayOnly: true },
    });
    const refused = nextRefusal(high);
    const linked: IDeviceMeshLink[] = [];
    high.onLink((link) => linked.push(link));
    await high.start();

    const topics = await (await pairOf(world.low, world.high)).relayInbox();
    const iceServers = await meshRelayIceServers(
      await pairOf(world.third, world.low),
      [relay.endpoint],
      Date.now(),
    );
    const impostorRelay = behindSymmetricNat(hub.connect(), log);
    impostorRelay.declarePresence([topics.inbound]);
    const instance = 'DDDDDDDDDDDDDDDDDDDDDD';
    const cid = 'EEEEEEEEEEEEEEEEEEEEEE';
    let impostorAdmitted = false;
    let impostorEnds!: () => void;
    const impostorEnded = new Promise<void>((resolve) => (impostorEnds = resolve));
    const impostor = new MeshPeerLink({
      role: 'offerer',
      createPeer: () =>
        new RtcPeer({ iceServers, forceTurn: true, loadDataChannel: loopbackDataChannel }),
      sendSignal: (signal) =>
        impostorRelay.send(topics.outbound, {
          v: 1,
          from: instance,
          to: high.instance,
          cid,
          ...signal,
        }),
      startHandshake: (binding) =>
        startDeviceHandshake(testIdentity, {
          role: 'initiator',
          identity: world.identity(world.third),
          sessionDescriptor: world.third.session,
          expectedPeerDeviceId: world.high.cert.deviceId,
          localFingerprint: binding.localFingerprint,
          remoteFingerprint: binding.remoteFingerprint,
          locality: 'another-host',
          localPolicy: ALL_CAPABILITIES,
          send: binding.send,
        }),
      connectTimeoutMs: 10_000,
      onAdmitted: () => (impostorAdmitted = true),
      onEnded: impostorEnds,
    });
    impostorRelay.onMessage((_topic, data) => {
      const signal = data as { kind: string; sdp?: string; candidate?: never };
      if (signal.kind === 'answer') impostor.onSignal({ kind: 'answer', sdp: signal.sdp! });
      else if (signal.kind === 'ice')
        impostor.onSignal({ kind: 'ice', candidate: signal.candidate! });
    });
    await impostor.offer();

    // The relay carried the connection far enough for the handshake to refuse it.
    await expect(refused).resolves.toMatchObject({ end: 'handshake' });
    expect(relay.allocationCount(world.third.cert.deviceId)).toBeGreaterThan(0);
    await pass(CLOSE_GRACE_MS);
    await impostorEnded;
    expect(impostorAdmitted).toBe(false);
    expect(linked).toEqual([]);
  });
});

describe('DeviceMeshNode — relay fallback order', () => {
  async function configuredTurn(): Promise<{ server: TurnServer; urls: string }> {
    const server = await TurnServer.start({
      host: '127.0.0.1',
      port: 0,
      authorize: (username) =>
        Promise.resolve(username === 'mine' ? { owner: 'me', password: 'secret' } : undefined),
    });
    cleanups.push(() => server.close());
    return { server, urls: `turn:127.0.0.1:${server.address.port}` };
  }

  it('the embedded relay comes first: a configured TURN server is not contacted while it works', async () => {
    const hub = createInMemoryMeshRelayHub();
    const relay = await embeddedRelay(world.third);
    const configured = await configuredTurn();
    const relays = {
      advertised: advertising(world.third, relay.endpoint),
      configured: [{ urls: configured.urls, username: 'mine', credential: 'secret' }],
      relayOnly: true,
    };
    const log = natLog();
    const low = node(hub, world.low, log, { relays });
    const high = node(hub, world.high, log, { relays });
    await Promise.all([low.start(), high.start()]);

    await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);

    expect(relay.allocationCount()).toBeGreaterThan(0);
    expect(configured.server.allocationCount()).toBe(0);
  });

  it('when the embedded relay does not carry a connection, the next attempt uses the configured TURN server', async () => {
    const hub = createInMemoryMeshRelayHub();
    // An advertised relay that is gone: its address is held here, and nothing answers at it.
    const gone = createSocket('udp4').bind(0, '127.0.0.1');
    cleanups.push(() => void gone.close());
    await once(gone, 'listening');
    const configured = await configuredTurn();
    const relays = {
      advertised: advertising(world.third, { host: '127.0.0.1', port: gone.address().port }),
      configured: [{ urls: configured.urls, username: 'mine', credential: 'secret' }],
      relayOnly: true,
    };
    const log = natLog();
    const low = node(hub, world.low, log, { relays });
    const high = node(hub, world.high, log, { relays });
    const asked = once(gone, 'message');
    await Promise.all([low.start(), high.start()]);

    const first = Promise.allSettled([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    await Promise.all([asked, log.answered]);
    await pass(CONNECT_MS);
    expect((await first).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(configured.server.allocationCount()).toBe(0);

    const [atLow] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    expect(atLow.admission.deviceId).toBe(world.high.cert.deviceId);
    expect(configured.server.allocationCount()).toBeGreaterThan(0);
  });

  it('with no relay advertised or configured and relay candidates required, the connection fails closed at once', async () => {
    const hub = createInMemoryMeshRelayHub();
    const log = natLog();
    const low = node(hub, world.low, log, { relays: { relayOnly: true } });
    const high = node(hub, world.high, log, { relays: { relayOnly: true } });
    await Promise.all([low.start(), high.start()]);

    const result = low.connect(world.high.cert.deviceId);
    void high.connect(world.low.cert.deviceId).catch(() => undefined);

    await expect(result).rejects.toBeInstanceOf(MeshRelayNeededError);
    await expect(result).rejects.toThrow(/a relay device is needed/);
    // It says why: relayed connections were required and there was nothing to relay through.
    await expect(result).rejects.toThrow(/only relayed connections are allowed/);
  });

  it('with no relay at all, a direct attempt the network defeats ends in the explicit relay error, not a silent failure', async () => {
    const hub = createInMemoryMeshRelayHub();
    const log = natLog();
    const over = { loadDataChannel: () => inProcessDataChannel };
    const low = node(hub, world.low, log, over);
    const high = node(hub, world.high, log, over);
    await Promise.all([low.start(), high.start()]);

    const outcome = Promise.allSettled([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    await log.answered;
    await pass(CONNECT_MS);
    const [atLow, atHigh] = await outcome;

    expect(atLow.status === 'rejected' && atLow.reason).toBeInstanceOf(MeshRelayNeededError);
    expect(atHigh.status === 'rejected' && atHigh.reason).toBeInstanceOf(MeshRelayNeededError);
    // The error carries why the direct attempt failed, not only the conclusion.
    const reason = (atLow as PromiseRejectedResult).reason as MeshRelayNeededError;
    expect(reason.cause).toBeInstanceOf(MeshLinkEndedError);
    expect(reason.message).toMatch(/no direct path was found/);
    expect(reason.message).toMatch(/during connecting/);
    expect(reason.message).toMatch(/ice \w+/);
    // Candidates were gathered, and none could cross.
    expect(log.candidates.length).toBeGreaterThan(0);
  });

  it('a peer that comes late: what defeated the attempt is reported, not that time ran out', async () => {
    const hub = createInMemoryMeshRelayHub();
    const log = natLog();
    const over = { loadDataChannel: () => inProcessDataChannel };
    const low = node(hub, world.low, log, over);
    const high = node(hub, world.high, log, over);
    await low.start();
    let settled = false;
    const outcome = low.connect(world.high.cert.deviceId).finally(() => (settled = true));
    outcome.catch(() => undefined);
    await pass(CONNECT_MS / 2);
    await high.start();
    await log.answered;

    // The attempt began halfway through the time `connect` waits, so its own time ends that much later.
    await pass(CONNECT_MS - 1);
    expect(settled).toBe(false);
    await pass(1);
    await expect(outcome).rejects.toThrow(/no direct path was found/);
  });

  it('a connection that fails once a path was found is reported as it failed, not as a missing relay', async () => {
    const hub = createInMemoryMeshRelayHub();
    // The answer names another certificate than the one its sender shows, so DTLS fails on the path.
    const otherCertificate = (relay: IMeshRelay): IMeshRelay => ({
      ...relay,
      send: (topic, data) => {
        const signal = data as { kind?: string; sdp?: string };
        const sdp = signal.sdp?.replace(/(a=fingerprint:sha-256 )\S+/, `$1${OTHER_FINGERPRINT}`);
        relay.send(topic, signal.kind === 'answer' ? { ...signal, sdp } : data);
      },
    });
    const over = { loadDataChannel: () => inProcessDataChannel };
    const low = node(hub, world.low, natLog(), { ...over, relay: hub.connect() });
    const high = node(hub, world.high, natLog(), {
      ...over,
      relay: otherCertificate(hub.connect()),
    });
    const refused = nextRefusal(low);
    await Promise.all([low.start(), high.start()]);

    const { error } = await refused;
    expect(error).toBeInstanceOf(MeshLinkEndedError);
    expect((error as MeshLinkEndedError).stage).toBe('connecting');
    expect((error as MeshLinkEndedError).message).toMatch(/connection failed.*a path was found/);
  });

  it('a direct attempt that fails before any path is tried is not called a missing relay', async () => {
    const hub = createInMemoryMeshRelayHub();
    const log = natLog();
    // The answer never reaches the offerer: signaling failed, which no relay would fix.
    const dropAnswers = (relay: IMeshRelay): IMeshRelay => ({
      ...relay,
      send: (topic, data) => {
        if ((data as { kind?: string }).kind === 'answer') log.answer();
        else relay.send(topic, data);
      },
    });
    const over = { loadDataChannel: () => inProcessDataChannel };
    const low = node(hub, world.low, log, over);
    const high = node(hub, world.high, log, { ...over, relay: dropAnswers(hub.connect()) });
    await Promise.all([low.start(), high.start()]);

    const outcome = Promise.allSettled([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    await log.answered;
    await pass(CONNECT_MS);
    const [atLow] = await outcome;

    expect(atLow.status).toBe('rejected');
    const reason = (atLow as PromiseRejectedResult).reason as unknown;
    expect(reason).not.toBeInstanceOf(MeshRelayNeededError);
    expect(reason).toBeInstanceOf(MeshLinkEndedError);
    expect((reason as MeshLinkEndedError).stage).toBe('signaling');
  });
});
