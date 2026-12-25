/** @jest-environment node */
import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  createRtcSessionClient,
  type TDeviceCredentialOutcome,
  type TRtcConnectionStatus,
} from '../rtc-session-client';

import {
  exportPublicKey,
  generateIdentityKeyPair,
  type startDeviceReconnect,
} from '@robota-sdk/agent-remote-pairing';

import type { IDeviceCredential, IDeviceCredentialStore } from '../device-credential-store';
import type { ISignalMessage } from '../rtc-signaling';
import type { startPairingHandshake, TPairingFrame } from '@robota-sdk/agent-remote-pairing';
import type { TServerMessage } from '@robota-sdk/agent-transport';

/**
 * `createRtcSessionClient` answerer glue: receive the host offer → create + send an
 * answer (capturing fingerprints) → wire the data channel through the responder gate → expose the session
 * only after pairing accepts. Driven with a fake signaling + fake `RTCPeerConnection` + injected handshake.
 */

const NATIVE_ANSWER = readFileSync(join(__dirname, 'fixtures/native-browser-answer.sdp'), 'utf8');
const OFFER_SDP =
  'v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\na=fingerprint:sha-256 AA:BB\r\n';

/** A controllable fake native RTCPeerConnection (data-channel answerer). */
function makeFakePeer() {
  let dataHandler: ((e: { channel: unknown }) => void) | null = null;
  const peer = {
    onicecandidate: null as unknown,
    set ondatachannel(h: (e: { channel: unknown }) => void) {
      dataHandler = h;
    },
    setRemoteDescription: jest.fn().mockResolvedValue(undefined),
    createAnswer: jest.fn().mockResolvedValue({ type: 'answer', sdp: NATIVE_ANSWER }),
    setLocalDescription: jest.fn().mockResolvedValue(undefined),
    localDescription: { type: 'answer', sdp: NATIVE_ANSWER },
    addIceCandidate: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
  };
  return { peer, fireDataChannel: (channel: unknown) => dataHandler?.({ channel }) };
}

function makeHandshakeStub(sessionKey = 'k') {
  const { promise: result, resolve } = Promise.withResolvers<{ sessionKey: string }>();
  const start: typeof startPairingHandshake = (_cryptoContext, options) => {
    options.send({ t: 'pair-nonce', nonce: 'stub' });
    return { result, onFrame: (_f: TPairingFrame) => {} };
  };
  /** Settles after the client, which waits on the same result, has acted on it. */
  const accept = async (): Promise<void> => {
    resolve({ sessionKey });
    await result;
  };
  return { start, accept };
}

/** What a client reported, in order; `next` settles in the report that brings a matching item. */
function log<T>() {
  const items: T[] = [];
  const watchers = new Set<(item: T) => void>();
  return {
    items,
    add(item: T): void {
      items.push(item);
      for (const watch of [...watchers]) watch(item);
    },
    next(matches: (item: T) => boolean = () => true): Promise<T> {
      return new Promise((resolve) => {
        const watch = (item: T): void => {
          if (!matches(item)) return;
          watchers.delete(watch);
          resolve(item);
        };
        watchers.add(watch);
      });
    },
  };
}

/** Every microtask queued so far, and every one those queue, has run once this settles. */
const macrotask = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('createRtcSessionClient (answerer glue)', () => {
  /** A client whose signaling, peers and data channels the test drives, one connection at a time. */
  function harness(extra: Partial<Parameters<typeof createRtcSessionClient>[0]> = {}) {
    const rooms: ((m: ISignalMessage) => void)[] = [];
    const peers: ReturnType<typeof makeFakePeer>[] = [];
    const signals = log<ISignalMessage>();
    const statuses = log<TRtcConnectionStatus>();
    const credentials = log<TDeviceCredentialOutcome>();
    const messages: TServerMessage[] = [];
    const client = createRtcSessionClient(
      {
        cryptoContext: testIdentity,
        relayUrl: 'wss://r',
        rendezvous: 'rv',
        secret: 's',
        createSignaling: () => ({
          send: signals.add,
          onSignal: (h) => {
            rooms.push(h);
            return () => {};
          },
          close: jest.fn(),
        }),
        createPeer: () => {
          const fake = makeFakePeer();
          peers.push(fake);
          return fake.peer as unknown as RTCPeerConnection;
        },
        ...extra,
      },
      {
        onMessage: (m) => messages.push(m),
        onStatusChange: statuses.add,
        onCredentialSettled: credentials.add,
      },
    );
    const status = (): TRtcConnectionStatus | undefined => statuses.items.at(-1);
    const nextStatus = (wanted: TRtcConnectionStatus) => statuses.next((st) => st === wanted);
    /** Offer on the latest room, and once it is answered, open a data channel on the latest peer. */
    const open = async () => {
      const answered = signals.next((m) => m.kind === 'answer');
      rooms.at(-1)!({ kind: 'offer', data: { type: 'offer', sdp: OFFER_SDP } });
      await answered;
      const sent = log<unknown>();
      const channel = {
        send: (data: string) => sent.add(JSON.parse(data)),
        close: jest.fn(),
        onmessage: null as unknown,
        onclose: null as unknown,
      };
      peers.at(-1)!.fireDataChannel(channel);
      const deliver = (frame: unknown) =>
        (channel.onmessage as (e: { data: string }) => void)({ data: JSON.stringify(frame) });
      return { channel, deliver, sent };
    };
    /** The latest peer's connection moves to `state`. */
    const drop = (state: RTCPeerConnectionState) => {
      const fake = peers.at(-1)!.peer as unknown as RTCPeerConnection & {
        connectionState: RTCPeerConnectionState;
        onconnectionstatechange: () => void;
      };
      fake.connectionState = state;
      fake.onconnectionstatechange();
    };
    return {
      client,
      statuses,
      status,
      nextStatus,
      credentials,
      messages,
      peers,
      rooms,
      open,
      drop,
    };
  }

  it('answers the offer, pairs, and exposes the session only post-accept', async () => {
    const hs = makeHandshakeStub();
    const h = harness({ startHandshake: hs.start });

    h.client.connect();
    expect(h.statuses.items).toContain('connecting');

    // Host sends the offer → the client answers; the data channel opens → pairing, nothing exposed yet.
    const { deliver, sent } = await h.open();
    expect(h.peers[0]!.peer.createAnswer).toHaveBeenCalled();
    expect(h.status()).toBe('pairing');
    deliver({ type: 'messages', messages: [] });
    expect(h.messages).toHaveLength(0); // pre-accept non-pairing frame dropped

    // Pairing accepts → get-messages sent; the host operator has not admitted the connection yet.
    await hs.accept();
    expect(h.status()).toBe('awaiting-approval');
    expect(h.statuses.items).not.toContain('connected');
    expect(sent.items.at(-1)).toEqual({ type: 'get-messages' });
    // The host's first session frame is its admission → connected, and session frames are delivered.
    deliver({ type: 'text_delta', delta: 'hi' });
    expect(h.status()).toBe('connected');
    expect(h.messages).toContainEqual({ type: 'text_delta', delta: 'hi' });

    h.client.disconnect();
    expect(h.status()).toBe('disconnected');
  });

  it('says the host refused when the channel closes before the host admitted it', async () => {
    const hs = makeHandshakeStub();
    const h = harness({ startHandshake: hs.start });
    h.client.connect();
    const { channel } = await h.open();
    await hs.accept();
    expect(h.status()).toBe('awaiting-approval');
    // The host operator said no: the host closes the channel without a session frame.
    (channel.onclose as () => void)();
    expect(h.status()).toBe('refused');
    expect(h.statuses.items).not.toContain('connected');
    h.client.disconnect();
  });

  it('a first connection lost before the host admitted it fails; a passing blip does not', async () => {
    const hs = makeHandshakeStub();
    const h = harness({ startHandshake: hs.start });
    h.client.connect();
    const { deliver } = await h.open();
    await hs.accept();
    h.drop('disconnected');
    expect(h.status()).toBe('awaiting-approval');
    deliver({ type: 'messages', messages: [] });
    expect(h.status()).toBe('connected');

    h.client.disconnect();

    const hs2 = makeHandshakeStub();
    const lost = harness({ startHandshake: hs2.start });
    lost.client.connect();
    await lost.open();
    await hs2.accept();
    lost.drop('failed');
    expect(lost.status()).toBe('failed');
    expect(lost.statuses.items).not.toContain('refused');
  });

  /** A credential store in memory; `save` can be made to fail. */
  function memoryCredentials() {
    const saved = new Map<string, IDeviceCredential>();
    const store: IDeviceCredentialStore = {
      get: async (origin, host) => saved.get(`${origin}|${host}`),
      save: async (origin, host, credential) => void saved.set(`${origin}|${host}`, credential),
      remove: async (origin, host) => void saved.delete(`${origin}|${host}`),
    };
    return { saved, store };
  }

  /** A device paired and admitted once, its enrollment settled, so a drop reconnects warm. */
  async function warmPaired(extra: Partial<Parameters<typeof createRtcSessionClient>[0]> = {}) {
    const hostKey = await generateIdentityKeyPair(true);
    const hostSpki = await exportPublicKey(hostKey.publicKey);
    // A real session key: the reconnect seed is derived from it.
    const hs = makeHandshakeStub('A'.repeat(43));
    const startReconnect = (() => ({
      result: Promise.resolve(),
      onFrame: () => {},
    })) as unknown as typeof startDeviceReconnect;
    // Each room wait ends only when the test releases it.
    const waits = log<() => void>();
    const h = harness({
      startHandshake: hs.start,
      deviceCredentials: memoryCredentials().store,
      startReconnect,
      sleep: () => new Promise<void>((resolve) => waits.add(resolve)),
      ...extra,
    });

    // First pairing, enrollment, then the host admits it.
    h.client.connect();
    const first = await h.open();
    // The device keypair is built async; the gate starts pairing once it exists.
    await first.sent.next((frame) => (frame as { t?: string }).t === 'pair-nonce');
    await hs.accept();
    const accepted = h.nextStatus('awaiting-approval');
    const enrolled = h.credentials.next();
    first.deliver({ t: 'enroll-key', spki: hostSpki });
    await accepted;
    first.deliver({ type: 'messages', messages: [] });
    expect(h.status()).toBe('connected');
    const enrollment = await enrolled;

    /** The link drops; settles once the client waits in the room it opened to find the host again. */
    const dropAndReopen = async () => {
      const waiting = waits.next();
      h.drop('disconnected');
      await waiting;
    };
    /** The host answers in the latest room and this side accepts it. */
    const reaccept = async () => {
      const reaccepted = h.nextStatus('awaiting-approval');
      const connection = await h.open();
      await reaccepted;
      return connection;
    };
    return { h, first, waits, enrollment, dropAndReopen, reaccept };
  }

  it('a warm reconnect waits for the host to admit it too, and asks something the host answers', async () => {
    const { h, first, dropAndReopen, reaccept } = await warmPaired();

    // The link drops; the client rediscovers the host and reconnects as this device.
    await dropAndReopen();
    expect(h.rooms).toHaveLength(2);
    const second = await reaccept();
    expect(second.sent.items.slice(-2)).toEqual([
      { type: 'resume', lastSeq: 0 },
      { type: 'get-executing' },
    ]);
    // The old channel closing late says nothing about this connection.
    (first.channel.onclose as () => void)();
    expect(h.status()).toBe('awaiting-approval');
    second.deliver({ type: 'executing', executing: false });
    expect(h.status()).toBe('connected');
    h.client.disconnect();
  });

  it('a link that keeps dropping while approval is pending gives up, instead of asking the operator forever', async () => {
    const { h, dropAndReopen, reaccept } = await warmPaired();
    // Each reconnect is accepted by this side and then drops before the host answers.
    const failed = h.nextStatus('failed');
    for (let cycle = 0; cycle < 12 && h.status() !== 'failed'; cycle++) {
      await Promise.race([dropAndReopen(), failed]);
      if (h.status() !== 'failed') await reaccept();
    }
    expect(h.status()).toBe('failed');
    h.client.disconnect();
  });

  it('a drop during an older reconnect loop leaves one live loop, and the current peer survives', async () => {
    // Nothing a loop awaits between two rooms leaves the microtask queue, so one macrotask is enough
    // to see everything a woken loop would do.
    const deriveRendezvous = jest.fn(
      async (_context: unknown, _seed: string, counter: number) => `room-${counter}`,
    );
    const { h, waits, dropAndReopen, reaccept } = await warmPaired({ deriveRendezvous });

    // Loop A reconnects and this side accepts; A is still in its room wait.
    await dropAndReopen();
    expect(h.rooms).toHaveLength(2);
    await reaccept();

    // That link drops too: loop B opens a room of its own and waits in it.
    await dropAndReopen();
    expect(h.rooms).toHaveLength(3);
    const current = h.peers[2]!.peer;
    expect(deriveRendezvous).toHaveBeenCalledTimes(2);

    // A wakes while B is still waiting: A stops instead of moving on and replacing B's peer.
    waits.items[0]!();
    await macrotask();
    expect(deriveRendezvous).toHaveBeenCalledTimes(2);
    expect(h.rooms).toHaveLength(3);
    expect(current.close).not.toHaveBeenCalled();

    // B's connection goes on and is admitted; B's own wait then ends with nothing more to do.
    const second = await reaccept();
    second.deliver({ type: 'executing', executing: false });
    expect(h.status()).toBe('connected');
    waits.items[1]!();
    await macrotask();
    expect(deriveRendezvous).toHaveBeenCalledTimes(2);
    expect(h.rooms).toHaveLength(3);
    expect(current.close).not.toHaveBeenCalled();
    h.client.disconnect();
  });

  it('a session that cannot come back ends when its link is lost; a passing blip does not end it', async () => {
    const { store } = memoryCredentials();
    const { h } = await warmPaired({
      deviceCredentials: { ...store, save: () => Promise.reject(new Error('storage is full')) },
    });
    h.drop('disconnected');
    expect(h.status()).toBe('connected');
    h.drop('failed');
    expect(h.status()).toBe('failed');
    expect(h.rooms).toHaveLength(1);
  });

  it.each([
    [
      'the stored credential cannot be read',
      {
        deviceCredentials: {
          ...memoryCredentials().store,
          get: () => Promise.reject(new Error('blocked')),
        },
      },
    ],
    ['no room can be derived', { deriveRendezvous: () => Promise.reject(new Error('no crypto')) }],
  ])('a reconnect fails when %s', async (_why, extra) => {
    const { h } = await warmPaired(extra);
    const failed = h.nextStatus('failed');
    h.drop('disconnected');
    await failed;
    expect(h.peers[0]!.peer.close).toHaveBeenCalled();
    // What becomes of the old link starts nothing any more.
    h.drop('failed');
    await macrotask();
    expect(h.status()).toBe('failed');
    expect(h.rooms).toHaveLength(1);
  });

  it('a pairing accepted over a link that is already lost counts for nothing', async () => {
    const hs = makeHandshakeStub();
    const h = harness({ startHandshake: hs.start });
    h.client.connect();
    await h.open();
    h.drop('failed');
    await hs.accept();
    await macrotask();
    expect(h.status()).toBe('failed');
  });

  it('a reconnect accepted over a link that is already lost does not end the search for the host', async () => {
    const accepted = Promise.withResolvers<void>();
    const { h, waits, dropAndReopen } = await warmPaired({
      startReconnect: (() => ({
        result: accepted.promise,
        onFrame: () => {},
      })) as unknown as typeof startDeviceReconnect,
    });
    await dropAndReopen();
    await h.open();
    h.drop('failed');
    accepted.resolve();
    await macrotask();
    expect(h.status()).toBe('pairing');
    // The room's wait ends, and the next one is tried.
    const waiting = waits.next();
    waits.items.at(-1)!();
    await waiting;
    expect(h.rooms).toHaveLength(3);
    h.client.disconnect();
  });

  it('a pairing fails when this device cannot make its key', async () => {
    const h = harness({
      startHandshake: makeHandshakeStub().start,
      deviceCredentials: memoryCredentials().store,
      generateDeviceKeyPair: () => Promise.reject(new Error('no crypto')),
    });
    h.client.connect();
    const failed = h.nextStatus('failed');
    await h.open();
    await failed;
  });

  it('a disconnect is the last word, also over a key of this device that fails after it', async () => {
    const key = Promise.withResolvers<CryptoKeyPair>();
    const h = harness({
      startHandshake: makeHandshakeStub().start,
      deviceCredentials: memoryCredentials().store,
      generateDeviceKeyPair: () => key.promise,
    });
    h.client.connect();
    await h.open();
    h.client.disconnect();
    key.reject(new Error('no crypto'));
    await macrotask();
    expect(h.status()).toBe('disconnected');
  });

  it('reports a pairing it could not save, and the session goes on', async () => {
    const error = new Error('storage is full');
    const { store } = memoryCredentials();
    const { h, enrollment } = await warmPaired({
      deviceCredentials: { ...store, save: () => Promise.reject(error) },
    });
    expect(enrollment).toEqual({ saved: false, error });
    expect(h.status()).toBe('connected');
    h.client.disconnect();
  });

  it('reports a reconnect whose moved counter it could not save', async () => {
    const error = new Error('storage is full');
    const { saved, store } = memoryCredentials();
    const save = jest.fn(store.save);
    const { h, enrollment, dropAndReopen, reaccept } = await warmPaired({
      deviceCredentials: { ...store, save },
    });
    expect(enrollment).toEqual({ saved: true });

    let settled = h.credentials.next();
    await dropAndReopen();
    await reaccept();
    expect(await settled).toEqual({ saved: true });
    expect([...saved.values()]).toMatchObject([{ reconnectCounter: 1 }]);

    save.mockRejectedValueOnce(error);
    settled = h.credentials.next();
    await dropAndReopen();
    await reaccept();
    expect(await settled).toEqual({ saved: false, error });
    h.client.disconnect();
  });

  it('takes one offer per connection and ignores any later one', async () => {
    const h = harness({ startHandshake: makeHandshakeStub().start });
    h.client.connect();
    const { peer } = h.peers[0]!;
    const candidateAdded = new Promise<void>((resolve) => {
      peer.addIceCandidate.mockImplementation(async () => resolve());
    });
    // A later offer would add fingerprints the DTLS layer would also accept.
    h.rooms[0]!({ kind: 'offer', data: { type: 'offer', sdp: OFFER_SDP } });
    h.rooms[0]!({ kind: 'offer', data: { type: 'offer', sdp: OFFER_SDP } });
    // Signals are handled one at a time, so the candidate is taken after both offers.
    h.rooms[0]!({ kind: 'ice', data: {} });
    await candidateAdded;
    expect(peer.setRemoteDescription).toHaveBeenCalledTimes(1);
    h.client.disconnect();
  });

  it('a disconnect is the last word, also over an offer that is being answered', async () => {
    const h = harness({ startHandshake: makeHandshakeStub().start });
    h.client.connect();
    const answer = Promise.withResolvers<{ type: string; sdp: string }>();
    const answering = new Promise<void>((resolve) => {
      h.peers[0]!.peer.createAnswer.mockImplementation(() => {
        resolve();
        return answer.promise;
      });
    });
    h.rooms[0]!({ kind: 'offer', data: { type: 'offer', sdp: OFFER_SDP } });
    await answering;
    h.client.disconnect();
    answer.resolve({ type: 'answer', sdp: NATIVE_ANSWER });
    await macrotask();
    expect(h.status()).toBe('disconnected');
  });

  it('fails closed on an offer that advertises two different fingerprints', async () => {
    const h = harness({ startHandshake: makeHandshakeStub().start });
    h.client.connect();
    const failed = h.nextStatus('failed');
    h.rooms[0]!({
      kind: 'offer',
      data: { type: 'offer', sdp: `${OFFER_SDP}a=fingerprint:sha-256 CC:DD\r\n` },
    });
    await failed;
    expect(h.peers[0]!.peer.setRemoteDescription).not.toHaveBeenCalled();
  });

  it('threads iceServers + forceTurn (iceTransportPolicy: relay) into the peer config', () => {
    const iceServers = [{ urls: 'turn:turn.example:3478', username: 'u', credential: 'p' }];
    let peerConfig: RTCConfiguration | undefined;
    createRtcSessionClient(
      {
        cryptoContext: testIdentity,
        relayUrl: 'wss://r',
        rendezvous: 'rv',
        secret: 's',
        iceServers,
        forceTurn: true,
        createSignaling: () => ({ send: jest.fn(), onSignal: () => () => {}, close: jest.fn() }),
        createPeer: (config) => {
          peerConfig = config;
          return makeFakePeer().peer as unknown as RTCPeerConnection;
        },
      },
      { onMessage: jest.fn(), onStatusChange: jest.fn() },
    ).connect();
    expect(peerConfig).toEqual({ iceServers, iceTransportPolicy: 'relay' });
  });

  it('a signaling error fails the client closed', () => {
    const statuses: TRtcConnectionStatus[] = [];
    let capturedOnError: (() => void) | undefined;
    const client = createRtcSessionClient(
      {
        cryptoContext: testIdentity,
        relayUrl: 'wss://r',
        rendezvous: 'rv',
        secret: 's',
        createSignaling: (opts) => {
          capturedOnError = opts.onError as () => void;
          return { send: jest.fn(), onSignal: () => () => {}, close: jest.fn() };
        },
        createPeer: () => makeFakePeer().peer as unknown as RTCPeerConnection,
      },
      { onMessage: jest.fn(), onStatusChange: (s) => statuses.push(s) },
    );
    client.connect();
    capturedOnError?.();
    expect(statuses).toContain('failed');
  });
});
