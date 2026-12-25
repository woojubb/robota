import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
import {
  DeviceHandshakeError,
  derivePairRendezvous,
  startDeviceHandshake,
  verifyDeviceChain,
  type IListUpdate,
} from '@robota-sdk/agent-remote-pairing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MAX_PENDING_BYTES, DEFAULT_MAX_PENDING_MS } from '../../index';
import {
  DeviceMeshNode,
  type IDeviceMeshLink,
  type IDeviceMeshNodeOptions,
} from '../device-mesh-node.js';
import { MeshLinkEndedError, MeshPeerLink } from '../mesh-peer-link.js';
import { createInMemoryMeshRelayHub, type IInMemoryMeshRelayHub } from '../mesh-relay.js';
import {
  dataChannelHolding,
  inProcessDataChannel,
  loopbackDataChannel,
} from './in-process-datachannel.js';
import {
  CLOSE_GRACE_MS,
  CONNECT_MS,
  PACE_MS,
  holdClock,
  nextLink,
  nextMessage,
  nextRefusal,
  pass,
  releaseClock,
  settled,
} from './mesh-clock.js';
import {
  ALL_CAPABILITIES,
  buildMeshWorld,
  type IMeshTestDevice,
  type IMeshTestWorld,
} from './mesh-fixtures.js';

import { RtcPeer } from '../rtc-peer.js';

import type { IDataChannelModule } from '../datachannel-loader.js';

// Only observed: when a pushed list was judged is told by nothing else.
vi.mock('@robota-sdk/agent-remote-pairing', async (original) => {
  const actual = await original<typeof import('@robota-sdk/agent-remote-pairing')>();
  return { ...actual, verifyDeviceChain: vi.fn(actual.verifyDeviceChain) };
});

let world: IMeshTestWorld;
const nodes: DeviceMeshNode[] = [];

beforeAll(async () => {
  world = await buildMeshWorld();
});

beforeEach(holdClock);

afterEach(() => {
  for (const node of nodes.splice(0)) node.stop();
  releaseClock();
});

/** The WebRTC module, counting the peer connections a node creates. */
function countingDataChannel(): { load: () => IDataChannelModule; created: () => number } {
  let count = 0;
  const Counted = function (
    name: string,
    config: ConstructorParameters<IDataChannelModule['PeerConnection']>[1],
  ) {
    count += 1;
    return new inProcessDataChannel.PeerConnection(name, config);
  } as unknown as IDataChannelModule['PeerConnection'];
  return { load: () => ({ PeerConnection: Counted }), created: () => count };
}

function inProcessPeer(): RtcPeer {
  return new RtcPeer({ loadDataChannel: () => inProcessDataChannel });
}

function node(
  hub: IInMemoryMeshRelayHub,
  device: IMeshTestDevice,
  over: Partial<IDeviceMeshNodeOptions> = {},
): DeviceMeshNode {
  const created = new DeviceMeshNode({
    cryptoContext: testIdentity,
    identity: world.identity(device),
    sessionDescriptor: device.session,
    localPolicy: ALL_CAPABILITIES,
    relay: hub.connect(),
    loadDataChannel: () => inProcessDataChannel,
    ...over,
  });
  nodes.push(created);
  return created;
}

/** The topic at which the pair's lower device takes what the higher one sends. */
async function inboxOfLow(): Promise<string> {
  const pair = await derivePairRendezvous(testIdentity, {
    ownKaPrivateKey: world.high.ka.privateKey,
    own: world.high.cert,
    peerDeviceId: world.low.cert.deviceId,
    lists: world.identity(world.high),
  });
  return (await pair.relayInbox()).outbound;
}

describe('DeviceMeshNode — CLI↔CLI connection over WebRTC', () => {
  it('two devices connect through the relay, admit each other by the device handshake, and exchange messages', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = node(hub, world.low, { loadDataChannel: loopbackDataChannel });
    const high = node(hub, world.high, { loadDataChannel: loopbackDataChannel });
    await Promise.all([low.start(), high.start()]);

    const [atLow, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);

    expect(atLow.admission.deviceId).toBe(world.high.cert.deviceId);
    expect(atHigh.admission.deviceId).toBe(world.low.cert.deviceId);
    expect(atLow.admission.trust).toBe('same-user-different-host');
    expect(atLow.admission.locality).toBe('another-host');
    // Each end names the same connection: its own fingerprint is the one the other end verified.
    expect(atLow.channelBinding.localFingerprint).toBe(atHigh.channelBinding.remoteFingerprint);
    expect(atHigh.channelBinding.localFingerprint).toBe(atLow.channelBinding.remoteFingerprint);
    expect(atLow.channelBinding.localFingerprint).not.toBe(atLow.channelBinding.remoteFingerprint);

    const toHigh = nextMessage(atHigh);
    atLow.send('hello from low');
    await expect(toHigh).resolves.toBe('hello from low');
    const toLow = nextMessage(atLow);
    atHigh.send('hello from high');
    await expect(toLow).resolves.toBe('hello from high');
  });

  it.each([
    ['more bytes than it may', 1, 0, /backpressure budget exceeded/],
    ['any for longer than it may', 0, DEFAULT_MAX_PENDING_MS + 1, /drain budget exceeded/],
  ])('a peer that leaves %s unread loses the connection', async (_what, more, later, reason) => {
    const hub = createInMemoryMeshRelayHub();
    let unwritten = 0;
    const low = node(hub, world.low, {
      loadDataChannel: () => dataChannelHolding(() => unwritten),
    });
    const high = node(hub, world.high);
    await Promise.all([low.start(), high.start()]);
    const [atLow, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    const heard: string[] = [];
    atHigh.onMessage((body) => heard.push(body));
    const causes: unknown[] = [];
    atLow.onClose(() => causes.push(atLow.closeCause));

    unwritten = DEFAULT_MAX_PENDING_BYTES;
    atLow.send('within both');
    await pass(later);
    expect(causes).toEqual([]);
    expect(atLow.closeCause).toBeUndefined();

    unwritten += more;
    atLow.send('beyond one');
    expect(causes).toEqual([expect.any(MeshLinkEndedError)]);
    expect(causes[0]).toMatchObject({
      end: 'stalled',
      stage: 'admitted',
      message: expect.stringMatching(reason),
    });
    expect((causes[0] as Error).message).not.toContain('closed by');
    expect(low.link(world.high.cert.deviceId)).toBeUndefined();
    await settled();
    expect(heard).toEqual(['within both']);
  });

  it('a peer this connection does not allow to message is not heard, and the connection ends', async () => {
    const hub = createInMemoryMeshRelayHub();
    // This device's policy grants the peer presence only.
    const low = node(hub, world.low, { localPolicy: ['presence'] });
    const high = node(hub, world.high);
    await Promise.all([low.start(), high.start()]);
    const [atLow, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    expect(atLow.admission.capabilities).toEqual(['presence']);
    await expect(atLow.authority.authorize('message')).resolves.toEqual({
      allowed: false,
      reason: 'not-granted',
    });
    const heard: string[] = [];
    atLow.onMessage((body) => heard.push(body));
    const closed = new Promise<void>((resolve) => atLow.onClose(resolve));

    atHigh.send('should not be heard');

    await closed;
    expect(heard).toEqual([]);
  });

  it('glare: both devices reaching for each other at once make exactly one connection, offered by the lower id', async () => {
    const hub = createInMemoryMeshRelayHub();
    const lowRtc = countingDataChannel();
    const highRtc = countingDataChannel();
    const low = node(hub, world.low, { loadDataChannel: lowRtc.load });
    const high = node(hub, world.high, { loadDataChannel: highRtc.load });
    expect(low.roleFor(world.high.cert.deviceId)).toBeUndefined();

    // Both start (each announcing itself) and both ask for the connection concurrently.
    await Promise.all([low.start(), high.start()]);
    const links = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    // A hello that waited for its turn is out by now, and would have made a second connection.
    await pass(PACE_MS);

    expect(low.roleFor(world.high.cert.deviceId)).toBe('offerer');
    expect(high.roleFor(world.low.cert.deviceId)).toBe('answerer');
    expect(lowRtc.created()).toBe(1);
    expect(highRtc.created()).toBe(1);
    expect(links[0]).toBe(links[2]);
    expect(links[1]).toBe(links[3]);
  });

  it("glare: an offer toward the pair's offerer is never taken", async () => {
    const hub = createInMemoryMeshRelayHub();
    const lowRtc = countingDataChannel();
    const low = node(hub, world.low, { loadDataChannel: lowRtc.load });
    const high = node(hub, world.high);
    await Promise.all([low.start(), high.start()]);
    const [established] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    let closed = false;
    established.onClose(() => (closed = true));
    const refusals: unknown[] = [];
    low.onRefusal((refusal) => refusals.push(refusal));

    // The higher-id side of the pair (anyone who can reach the pair's inbox) sends an offer to the
    // lower-id device, as if the higher one had decided to open the connection itself.
    const topics = await (
      await derivePairRendezvous(testIdentity, {
        ownKaPrivateKey: world.high.ka.privateKey,
        own: world.high.cert,
        peerDeviceId: world.low.cert.deviceId,
        lists: world.identity(world.high),
      })
    ).relayInbox();
    const rogue = hub.connect();
    rogue.send(topics.outbound, {
      v: 1,
      kind: 'offer',
      from: 'AAAAAAAAAAAAAAAAAAAAAA',
      to: low.instance,
      cid: 'BBBBBBBBBBBBBBBBBBBBBB',
      sdp: await inProcessPeer().createOffer(),
    });
    // An attempt made of the offer would have had its turn, and run out of time, by now.
    await pass(PACE_MS + CONNECT_MS);

    // No second connection, and the pair's one connection is untouched.
    expect(lowRtc.created()).toBe(1);
    expect(refusals).toEqual([]);
    expect(closed).toBe(false);
    expect(low.link(world.high.cert.deviceId)).toBe(established);
  });

  it('a revoked device is refused: the freshness lookup brings a revocation and the handshake refuses it', async () => {
    const hub = createInMemoryMeshRelayHub();
    const revocation = await world.revoking(world.high);
    const low = node(hub, world.low, {
      // A signing-key holder answers the freshness lookup with a list that revokes `high`.
      fetchLatestLists: () => Promise.resolve({ revocation }),
    });
    const refused = nextRefusal(low);
    const high = node(hub, world.high);
    const admitted: IDeviceMeshLink[] = [];
    low.onLink((link) => admitted.push(link));
    await Promise.all([low.start(), high.start()]);

    const outcome = Promise.allSettled([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    const error = (await refused).error as Error;
    await pass(CLOSE_GRACE_MS);
    const [atLow, atHigh] = await outcome;

    // Both sides: a link is admitted only once each side admitted the other.
    expect(atLow.status).toBe('rejected');
    expect(atHigh.status).toBe('rejected');
    expect(admitted).toHaveLength(0);
    // Refused by the handshake's chain check, or dropped as soon as the adopted list is in force.
    if (error instanceof MeshLinkEndedError) {
      // The refusal says what happened: which step, which role, what the connection went through.
      expect(error.end).toBe('handshake');
      expect(error.stage).toBe('handshake');
      expect(error.role).toBe('offerer');
      expect(error.peer?.history).toContain('connected');
      expect(error.cause).toBeInstanceOf(DeviceHandshakeError);
      expect((error.cause as DeviceHandshakeError).chain?.reason).toBe('revoked');
      expect(error.message).toMatch(/during handshake as offerer.*revoked.*connection connected/);
    } else {
      expect(error.message).toMatch(/revoked/);
    }
    // The revocation is in force for the rest of the run: the device is no longer reached for.
    await expect(low.connect(world.high.cert.deviceId)).rejects.toThrow(
      /not a rostered, unrevoked/,
    );
    // Not even when the caller later hands over the older lists it still has stored.
    await low.refresh({ identity: world.identity(world.low) });
    await expect(low.connect(world.high.cert.deviceId)).rejects.toThrow(
      /not a rostered, unrevoked/,
    );
  });

  it('one connection per pair: a peer that restarts gets a fresh connection that replaces the old one', async () => {
    const hub = createInMemoryMeshRelayHub();
    const approve = vi.fn(async () => true);
    const low = node(hub, world.low, { operatorApprover: { approve } });
    const first = node(hub, world.high);
    await Promise.all([low.start(), first.start()]);
    const before = await low.connect(world.high.cert.deviceId);
    await expect(before.authority.authorize('drive')).resolves.toEqual({ allowed: true });
    let beforeClosed = false;
    before.onClose(() => (beforeClosed = true));

    // The same device runs again (a new process) while the old connection has not been noticed as gone.
    const second = node(hub, world.high);
    const replacement = nextLink(low);
    await second.start();
    const reached = second.connect(world.low.cert.deviceId);
    await pass(PACE_MS);
    const [after, atSecond] = await Promise.all([replacement, reached]);

    expect(low.link(world.high.cert.deviceId)).toBe(after);
    expect(beforeClosed).toBe(true);
    await expect(before.authority.authorize('drive')).resolves.toEqual({
      allowed: false,
      reason: 'declined',
    });
    await expect(before.authority.authorize('message')).resolves.toEqual({
      allowed: false,
      reason: 'declined',
    });
    await expect(after.authority.authorize('drive')).resolves.toEqual({ allowed: true });
    expect(approve).toHaveBeenCalledTimes(2);
    const received = nextMessage(atSecond);
    after.send('to the new run');
    await expect(received).resolves.toBe('to the new run');
  });

  it('forged announcements neither cut an admitted connection nor open connections without bound', async () => {
    const hub = createInMemoryMeshRelayHub();
    const lowRtc = countingDataChannel();
    const low = node(hub, world.low, { loadDataChannel: lowRtc.load });
    const high = node(hub, world.high);
    await Promise.all([low.start(), high.start()]);
    const [established, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    let closed = false;
    established.onClose(() => (closed = true));
    expect(lowRtc.created()).toBe(1);

    // Anyone who can reach the pair's inbox (the relay) announces 50 "new runs" of the peer.
    const topics = await (
      await derivePairRendezvous(testIdentity, {
        ownKaPrivateKey: world.high.ka.privateKey,
        own: world.high.cert,
        peerDeviceId: world.low.cert.deviceId,
        lists: world.identity(world.high),
      })
    ).relayInbox();
    const forger = hub.connect();
    for (let i = 0; i < 50; i += 1) {
      forger.send(topics.outbound, {
        v: 1,
        kind: 'hello',
        from: `${String(i).padStart(2, '0')}${'F'.repeat(20)}`,
      });
    }
    // Paced: one more attempt once a second has passed since the first, not one per announcement.
    await pass(PACE_MS - 1);
    expect(lowRtc.created()).toBe(1);
    await pass(1);
    expect(lowRtc.created()).toBe(2);
    await pass(PACE_MS);
    expect(lowRtc.created()).toBe(2);

    expect(closed).toBe(false);
    expect(low.link(world.high.cert.deviceId)).toBe(established);
    const received = nextMessage(atHigh);
    established.send('still connected');
    await expect(received).resolves.toBe('still connected');
  });

  it('lists handed over later apply to the running node: a revoked peer loses its connection', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = node(hub, world.low, { operatorApprover: { approve: async () => true } });
    const high = node(hub, world.high);
    await Promise.all([low.start(), high.start()]);
    const established = await low.connect(world.high.cert.deviceId);
    await expect(established.authority.authorize('drive')).resolves.toEqual({ allowed: true });
    let closed = false;
    established.onClose(() => (closed = true));

    await low.refresh({
      identity: world.identity(world.low, { revocation: await world.revoking(world.high) }),
    });

    expect(closed).toBe(true);
    await expect(established.authority.authorize('drive')).resolves.toEqual({
      allowed: false,
      reason: 'declined',
    });
    await expect(established.authority.authorize('message')).resolves.toEqual({
      allowed: false,
      reason: 'declined',
    });
    expect(low.link(world.high.cert.deviceId)).toBeUndefined();
    await expect(low.connect(world.high.cert.deviceId)).rejects.toThrow(
      /not a rostered, unrevoked/,
    );
  });

  it('closing an admitted link withdraws an unresolved operator question and ends its authority', async () => {
    const hub = createInMemoryMeshRelayHub();
    let questionSignal: AbortSignal | undefined;
    const low = node(hub, world.low, {
      operatorApprover: {
        approve: (_request, signal) => {
          questionSignal = signal;
          return new Promise<boolean>(() => {});
        },
      },
    });
    const high = node(hub, world.high);
    await Promise.all([low.start(), high.start()]);
    const established = await low.connect(world.high.cert.deviceId);
    const pending = established.authority.authorize('drive');
    established.close();
    expect(questionSignal?.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ allowed: false, reason: 'declined' });
    await expect(established.authority.authorize('message')).resolves.toEqual({
      allowed: false,
      reason: 'declined',
    });
  });

  it('a bound the caller names is kept, whatever is under way', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = node(hub, world.low);
    await low.start();
    const outcome = expect(low.connect(world.high.cert.deviceId, PACE_MS)).rejects.toThrow(
      /in time/,
    );
    hub.connect().send(await inboxOfLow(), { v: 1, kind: 'hello', from: 'F'.repeat(22) });
    await pass(PACE_MS);
    await outcome;
  });

  it('forged announcements that replace the attempt under way do not keep a connect waiting', async () => {
    const hub = createInMemoryMeshRelayHub();
    const lowRtc = countingDataChannel();
    const low = node(hub, world.low, { loadDataChannel: lowRtc.load });
    await low.start();
    const topic = await inboxOfLow();
    const forger = hub.connect();
    const outcome = low.connect(world.high.cert.deviceId).catch((error: Error) => error.message);
    let elapsed = 0;
    for (; elapsed < 2 * CONNECT_MS; elapsed += PACE_MS) {
      const from = `${String(elapsed / PACE_MS).padStart(2, '0')}${'F'.repeat(20)}`;
      forger.send(topic, { v: 1, kind: 'hello', from });
      await pass(PACE_MS);
    }
    expect(lowRtc.created()).toBe(2 * (CONNECT_MS / PACE_MS));
    await expect(outcome).resolves.toMatch(/in time/);
  });

  it('stopping rejects a pending connect at once', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = node(hub, world.low);
    await low.start();
    const pending = low.connect(world.high.cert.deviceId, 30_000);
    low.stop();
    await expect(pending).rejects.toThrow(/stopped/);
  });

  it('a device whose own list revokes the peer does not even reach for it', async () => {
    const hub = createInMemoryMeshRelayHub();
    const revocation = await world.revoking(world.high);
    const low = new DeviceMeshNode({
      cryptoContext: testIdentity,
      identity: world.identity(world.low, { revocation }),
      sessionDescriptor: world.low.session,
      localPolicy: ALL_CAPABILITIES,
      relay: hub.connect(),
    });
    nodes.push(low);
    await low.start();
    await expect(low.connect(world.high.cert.deviceId)).rejects.toThrow(
      /not a rostered, unrevoked/,
    );
  });
});

describe('DeviceMeshNode — newer lists reach linked devices over the live connection', () => {
  it('a list one device takes up is pushed to a linked device, whatever that device lets the peer ask', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = node(hub, world.low);
    let adopt!: (update: IListUpdate) => void;
    const adopted = new Promise<IListUpdate>((resolve) => (adopt = resolve));
    // Lists are not a capability: a device that grants its peer presence only still takes them.
    const high = node(hub, world.high, { localPolicy: ['presence'], onListsAdopted: adopt });
    await Promise.all([low.start(), high.start()]);
    const [, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    const heard: string[] = [];
    let closed = false;
    atHigh.onMessage((body) => heard.push(body));
    atHigh.onClose(() => (closed = true));

    const revocation = await world.revoking(world.third);
    await low.refresh({ identity: world.identity(world.low, { revocation }) });

    const update = await adopted;
    expect(update.revocation).toEqual(revocation);
    expect(update.roster).toBeUndefined();
    await expect(high.connect(world.third.cert.deviceId)).rejects.toThrow(
      /not a rostered, unrevoked/,
    );
    // The lists are the node's own business: the application hears nothing and the link stays.
    expect(heard).toEqual([]);
    expect(closed).toBe(false);
    expect(high.link(world.low.cert.deviceId)).toBe(atHigh);
  });

  it("a sync that fails while lists advance is the caller's to handle, never an unhandled rejection", async () => {
    const hub = createInMemoryMeshRelayHub();
    const relay = hub.connect();
    let failing = false;
    const low = node(hub, world.low, {
      relay: {
        ...relay,
        declarePresence: (topics: readonly string[]) => {
          if (failing) throw new Error('relay gone');
          relay.declarePresence(topics);
        },
      },
    });
    await low.start();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      failing = true;
      const revocation = await world.revoking(world.third);
      await expect(
        low.refresh({ identity: world.identity(world.low, { revocation }) }),
      ).rejects.toThrow(/relay gone/);
      await settled();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a pushed list that does not verify, or is not newer, is ignored and the link stays', async () => {
    const hub = createInMemoryMeshRelayHub();
    const adopted: IListUpdate[] = [];
    const low = node(hub, world.low);
    const high = node(hub, world.high, { onListsAdopted: (update) => adopted.push(update) });
    await Promise.all([low.start(), high.start()]);
    const [atLow, atHigh] = await Promise.all([
      low.connect(world.high.cert.deviceId),
      high.connect(world.low.cert.deviceId),
    ]);
    const heard = nextMessage(atHigh);
    vi.mocked(verifyDeviceChain).mockClear();

    const revocation = await world.revoking(world.third);
    const current = world.identity(world.high);
    for (const frame of [
      // Signed for seq 11, claiming 12.
      { t: 'mesh-lists', revocation: { ...revocation, seq: 12 } },
      // The same list the device already holds.
      { t: 'mesh-lists', roster: current.roster, revocation: current.revocation },
      { t: 'mesh-lists', revocation: 'not a list' },
    ]) {
      atLow.send(JSON.stringify(frame));
    }
    atLow.send('still here');

    await expect(heard).resolves.toBe('still here');
    // Only the first claims to be newer, so only it is judged, and that takes longer than a message.
    expect(verifyDeviceChain).toHaveBeenCalledOnce();
    await expect(vi.mocked(verifyDeviceChain).mock.results[0]!.value).resolves.toMatchObject({
      ok: false,
    });
    expect(adopted).toEqual([]);
    expect(high.link(world.low.cert.deviceId)).toBe(atHigh);
    // The device it names is still a peer.
    expect(high.roleFor(world.third.cert.deviceId)).toBeDefined();
  });
});

describe('DeviceMeshNode — the peer is the device its inbox belongs to', () => {
  it("another rostered device reaching the pair's inbox is refused before it is told it was admitted", async () => {
    const hub = createInMemoryMeshRelayHub();
    const high = node(hub, world.high);
    const refused = nextRefusal(high);
    const linked: IDeviceMeshLink[] = [];
    high.onLink((link) => linked.push(link));
    await high.start();

    // The relay moves a third device's offer into the low–high inbox and returns high's answer to it.
    const topics = await (
      await derivePairRendezvous(testIdentity, {
        ownKaPrivateKey: world.low.ka.privateKey,
        own: world.low.cert,
        peerDeviceId: world.high.cert.deviceId,
        lists: world.identity(world.low),
      })
    ).relayInbox();
    const relay = hub.connect();
    relay.declarePresence([topics.inbound]);
    const instance = 'DDDDDDDDDDDDDDDDDDDDDD';
    const cid = 'EEEEEEEEEEEEEEEEEEEEEE';
    let thirdAdmitted = false;
    let thirdEnds!: () => void;
    const thirdEnded = new Promise<void>((resolve) => (thirdEnds = resolve));
    const third = new MeshPeerLink({
      role: 'offerer',
      createPeer: inProcessPeer,
      sendSignal: (signal) =>
        relay.send(topics.outbound, { v: 1, from: instance, to: high.instance, cid, ...signal }),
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
      onAdmitted: () => (thirdAdmitted = true),
      onEnded: thirdEnds,
    });
    relay.onMessage((_topic, data) => {
      const signal = data as { kind: string; sdp?: string; candidate?: never };
      if (signal.kind === 'answer') third.onSignal({ kind: 'answer', sdp: signal.sdp! });
      else if (signal.kind === 'ice') third.onSignal({ kind: 'ice', candidate: signal.candidate! });
    });
    await third.offer();

    await expect(refused).resolves.toMatchObject({ end: 'handshake' });
    await pass(CLOSE_GRACE_MS);
    await thirdEnded;
    expect(thirdAdmitted).toBe(false);
    expect(linked).toEqual([]);
  });
});

describe('MeshPeerLink — admission gate', () => {
  it('the answerer refuses an offer advertising more than one DTLS fingerprint before creating a connection', async () => {
    let created = 0;
    let end!: (error: MeshLinkEndedError) => void;
    const ended = new Promise<MeshLinkEndedError>((resolve) => (end = resolve));
    const link = new MeshPeerLink({
      role: 'answerer',
      createPeer: () => {
        created += 1;
        return inProcessPeer();
      },
      sendSignal: () => undefined,
      startHandshake: () => {
        throw new Error('unreachable');
      },
      connectTimeoutMs: 5_000,
      onAdmitted: () => undefined,
      onEnded: (_end, error) => end(error),
    });
    const sdp = (await inProcessPeer().createOffer()).replace(
      /(a=fingerprint:[^\r\n]+\r\n)/,
      `$1a=fingerprint:sha-256 ${Array.from({ length: 32 }, () => 'AB').join(':')}\r\n`,
    );

    link.onSignal({ kind: 'offer', sdp });

    const error = await ended;
    expect(error).toMatchObject({ end: 'channel-binding', stage: 'connecting', role: 'answerer' });
    expect(error.message).toMatch(/more than one DTLS fingerprint/);
    expect(created).toBe(0);
  });

  it('a frame that is not a handshake frame before admission is never delivered and ends the connection', async () => {
    const hub = createInMemoryMeshRelayHub();
    const low = node(hub, world.low);
    const refused = nextRefusal(low);
    const delivered: string[] = [];
    low.onLink((link) => link.onMessage((body) => delivered.push(body)));
    await low.start();

    // A peer holding the pair's inbox that smuggles a message ahead of its handshake.
    const topics = await (
      await derivePairRendezvous(testIdentity, {
        ownKaPrivateKey: world.high.ka.privateKey,
        own: world.high.cert,
        peerDeviceId: world.low.cert.deviceId,
        lists: world.identity(world.high),
      })
    ).relayInbox();
    const relay = hub.connect();
    const instance = 'CCCCCCCCCCCCCCCCCCCCCC';
    let rogue: MeshPeerLink | undefined;
    relay.onMessage((_topic, data) => {
      const signal = data as {
        kind: string;
        from: string;
        cid: string;
        sdp?: string;
        candidate?: never;
      };
      if (signal.kind !== 'offer' && signal.kind !== 'ice') return;
      if (signal.kind === 'offer') {
        const send = (s: object): void =>
          relay.send(topics.outbound, {
            v: 1,
            from: instance,
            to: signal.from,
            cid: signal.cid,
            ...s,
          });
        rogue = new MeshPeerLink({
          role: 'answerer',
          createPeer: inProcessPeer,
          sendSignal: send,
          startHandshake: (binding) => {
            binding.send({ t: 'mesh-msg', body: 'smuggled' });
            return startDeviceHandshake(testIdentity, {
              role: 'responder',
              identity: world.identity(world.high),
              sessionDescriptor: world.high.session,
              localFingerprint: binding.localFingerprint,
              remoteFingerprint: binding.remoteFingerprint,
              locality: 'another-host',
              localPolicy: ALL_CAPABILITIES,
              send: binding.send,
            });
          },
          connectTimeoutMs: 10_000,
          onAdmitted: () => undefined,
          onEnded: () => undefined,
        });
        rogue.onSignal({ kind: 'offer', sdp: signal.sdp! });
      } else {
        rogue?.onSignal({ kind: 'ice', candidate: (data as { candidate: never }).candidate });
      }
    });
    relay.declarePresence([topics.inbound]);
    relay.send(topics.outbound, { v: 1, kind: 'hello', from: instance });

    await expect(refused).resolves.toMatchObject({ end: 'handshake' });
    expect(delivered).toEqual([]);
    rogue?.close();
  });
});
