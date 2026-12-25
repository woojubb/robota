import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
/**
 * Beyond the local network: rendezvous records on public item stores (the Mainline DHT, pkarr
 * relays) and live signaling over public Nostr relays — all through in-process fakes; nothing here
 * reaches the public network.
 */
import {
  RENDEZVOUS_EPOCH_MS,
  derivePairRendezvous,
  issueDeviceRevocationList,
  rendezvousEpoch,
  startDeviceHandshake,
} from '@robota-sdk/agent-remote-pairing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  loadDataChannel,
  type IDataChannelModule,
  type INdcConfig,
} from '../datachannel-loader.js';
import { DeviceMeshNode, type IDeviceMeshLink } from '../device-mesh-node.js';
import {
  DiscoveringMeshRelay,
  type IDiscoveringMeshRelayOptions,
} from '../discovering-mesh-relay.js';
import { startMainlineDhtStore, type IMainlineDht } from '../mainline-dht-store.js';
import { MeshDht, type IFetchedLists, type IMeshDhtOptions } from '../mesh-dht.js';
import {
  createInMemoryItemNetwork,
  createPkarrRelayStore,
  decodePkarrPacket,
  encodePkarrPacket,
  type IInMemoryItemNetwork,
  type IRendezvousItemStore,
} from '../mesh-item-store.js';
import { startMeshLanListener } from '../mesh-lan-listener.js';
import { MeshPeerLink } from '../mesh-peer-link.js';
import {
  HINTS_PADDED_BYTES,
  bep44SignedBytes,
  chunkJson,
  ed25519FromSeed,
  itemAddress,
  publishJitter,
  signMutableItem,
  type IItemAddress,
} from '../mesh-records.js';
import { createInMemoryMeshRelayHub, type IMeshRelay } from '../mesh-relay.js';
import {
  NostrMeshRelay,
  createInMemoryNostrHub,
  type INostrEvent,
  type INostrRelayPool,
} from '../nostr-mesh-relay.js';
import { RtcPeer } from '../rtc-peer.js';
import {
  ALL_CAPABILITIES,
  buildMeshWorld,
  type IMeshTestDevice,
  type IMeshTestWorld,
} from './mesh-fixtures.js';

import type { IMeshPeerRoute } from '../mesh-discovery.js';
import type { IWebSocketLike } from '../ws-signaling-client.js';

/** The time everywhere here, in the middle of an epoch. */
const NOW = Date.UTC(2026, 0, 15, 12, 30);
const EPOCH = rendezvousEpoch(NOW);
const LOCAL = '127.0.0.1';
/** The deadline of a step that must succeed: only the test's own bound ends one that hangs. */
const NEVER_MS = 2 ** 31 - 1;

let world: IMeshTestWorld;
let stranger: IMeshTestWorld;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  world = await buildMeshWorld(NOW);
  stranger = await buildMeshWorld(NOW);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function routeOf(
  own: IMeshTestDevice,
  peer: IMeshTestDevice,
  of: IMeshTestWorld = world,
): Promise<IMeshPeerRoute> {
  const rendezvous = await derivePairRendezvous(testIdentity, {
    ownKaPrivateKey: own.ka.privateKey,
    own: own.cert,
    peerDeviceId: peer.cert.deviceId,
    lists: of.identity(own),
  });
  return { deviceId: peer.cert.deviceId, ...(await rendezvous.relayInbox()), rendezvous };
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const never = (): AbortSignal => new AbortController().signal;

interface IWatchedItemNetwork extends IInMemoryItemNetwork {
  /** Resolves once every one of `records` is stored. */
  holds(records: readonly IItemAddress[]): Promise<void>;
}

function itemNetwork(): IWatchedItemNetwork {
  const network = createInMemoryItemNetwork();
  const waiting = new Set<() => void>();
  const stored = ({ key, salt }: IItemAddress): boolean =>
    network
      .items()
      .some((item) => hex(item.k) === hex(key.publicKey) && hex(item.salt!) === hex(salt));
  return {
    ...network,
    store: () => {
      const store = network.store();
      return {
        ...store,
        put: async (...args) => {
          await store.put(...args);
          for (const check of waiting) check();
        },
      };
    },
    holds: (records) =>
      new Promise((resolve) => {
        const check = (): void => {
          if (!records.every(stored)) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      }),
  };
}

/** What a device publishes for the peer of `route`: its hints, and each chunk of its lists. */
async function recordsOf(
  route: IMeshPeerRoute,
  revocation?: unknown,
  epoch = EPOCH,
): Promise<IItemAddress[]> {
  const chunks = revocation === undefined ? [] : await chunkJson({ r: revocation });
  return Promise.all([
    itemAddress(route.rendezvous, 'hints', 'outbound', epoch),
    ...chunks.map((_, chunk) =>
      itemAddress(route.rendezvous, 'revocation', 'outbound', epoch, chunk),
    ),
  ]);
}

/** A device's records on `networks`; `advertise` resolves once every one of them is stored. */
class StoredDht extends MeshDht {
  public constructor(
    private readonly networks: readonly IWatchedItemNetwork[],
    private readonly settings: Partial<IMeshDhtOptions>,
  ) {
    super({
      stores: networks.map((network) => network.store()),
      addresses: () => [LOCAL],
      maxPublishJitterMs: 0,
      lookupTimeoutMs: NEVER_MS,
      now: () => NOW,
      ...settings,
    });
  }

  public override async advertise(routes: readonly IMeshPeerRoute[], port: number): Promise<void> {
    await super.advertise(routes, port);
    const epoch = rendezvousEpoch(this.settings.now?.() ?? NOW);
    const revocation = this.settings.lists?.()?.revocation;
    const records = await Promise.all(routes.map((route) => recordsOf(route, revocation, epoch)));
    await Promise.all(this.networks.map((network) => network.holds(records.flat())));
  }
}

function dhtOn(
  networks: IWatchedItemNetwork | readonly IWatchedItemNetwork[],
  options: Partial<IMeshDhtOptions> = {},
): MeshDht {
  const dht = new StoredDht([networks].flat(), options);
  cleanups.push(() => dht.close());
  return dht;
}

function nostrOn(
  pool: INostrRelayPool,
  now: () => number = () => NOW,
  onError?: (error: Error) => void,
): NostrMeshRelay {
  const relay = new NostrMeshRelay({ pool, now, ...(onError !== undefined ? { onError } : {}) });
  cleanups.push(() => relay.close());
  return relay;
}

/** The next signal `relay` delivers, with the topic it came for. */
function nextSignal(relay: IMeshRelay): Promise<[string, unknown]> {
  return new Promise((resolve) => {
    const off = relay.onMessage((topic, data) => {
      off();
      resolve([topic, data]);
    });
  });
}

/**
 * Every string that would tell whose a record is, as it would appear in plaintext. Short names are
 * left out: random ciphertext contains them by chance.
 */
function identifying(): string[] {
  const out = ['ConversationAgent'];
  for (const device of [world.low, world.high, world.third]) {
    out.push(device.cert.deviceId, device.cert.userId);
  }
  return out;
}

/** Nothing a Nostr relay saw tells whose it is, as sent or in the bytes its content stands for. */
function expectUnnamed(events: readonly INostrEvent[], topics: readonly string[]): void {
  const sent = JSON.stringify(events);
  const decoded = JSON.stringify(
    events.map((event) => ({
      ...event,
      content: Buffer.from(event.content, 'base64').toString('latin1'),
    })),
  );
  for (const value of [...identifying(), ...topics]) {
    expect(sent).not.toContain(value);
    expect(decoded).not.toContain(value);
  }
  // A word this short turns up in base64 by chance, not in bytes.
  expect(decoded).not.toContain('agent');
}

describe('rendezvous records', () => {
  it('are opaque, fixed-size, and differ per direction and per epoch', async () => {
    const network = itemNetwork();
    let now = NOW;
    const lowDht = dhtOn(network, {
      now: () => now,
      lists: () => ({ revocation: world.identity(world.low).revocation }),
    });
    const highDht = dhtOn(network, { now: () => now });
    const lowToHigh = await routeOf(world.low, world.high);
    const highToLow = await routeOf(world.high, world.low);

    await lowDht.advertise([lowToHigh], 4242);
    await highDht.advertise([highToLow], 4343);
    expect(network.items()).toHaveLength(3);
    now += RENDEZVOUS_EPOCH_MS;
    await lowDht.advertise([lowToHigh], 4242);
    expect(network.items()).toHaveLength(5);

    const items = network.items();
    // No key or salt repeats: each direction and each epoch has its own.
    expect(new Set(items.map((i) => hex(i.k))).size).toBe(items.length);
    expect(new Set(items.map((i) => hex(i.salt!))).size).toBe(items.length);
    // Every field as the bytes it carries, where a plaintext value would read as itself.
    const plain = items
      .map((i) => [i.k, i.salt!, i.v].map((b) => Buffer.from(b).toString('latin1')).join('\n'))
      .join('\n');
    // And the key and salt as hex too, where an id or a topic written as hex would show.
    const wire = `${plain}\n${items.map((i) => `${hex(i.k)}\n${hex(i.salt!)}`).join('\n')}`;
    for (const value of [...identifying(), 'agent']) expect(wire).not.toContain(value);
    for (const route of [lowToHigh, highToLow]) {
      expect(wire).not.toContain(route.inbound);
      expect(wire).not.toContain(route.outbound);
    }
    expect(plain).not.toContain(LOCAL);
    // The port as the hints encode it. Only the bytes are searched: four digits turn up in random
    // hex by chance, and a port written into a field shows in its bytes.
    expect(plain).not.toContain('4242');
    // Hints are one size whatever they hold.
    const hintSizes = new Set(items.filter((i) => i.v.length < 700).map((i) => i.v.length));
    expect([...hintSizes]).toEqual([HINTS_PADDED_BYTES + 28]);
  });

  it('are found by the peer at this epoch and the adjacent ones, and not by anyone else', async () => {
    const network = itemNetwork();
    const highDht = dhtOn(network);
    await highDht.advertise([await routeOf(world.high, world.low)], 4343);
    const toHigh = await routeOf(world.low, world.high);

    for (const shift of [-1, 0, 1]) {
      const lowDht = dhtOn(network, { now: () => NOW + shift * RENDEZVOUS_EPOCH_MS });
      await expect(lowDht.candidates(toHigh, never())).resolves.toEqual([
        { host: LOCAL, port: 4343 },
      ]);
    }
    const later = dhtOn(network, { now: () => NOW + 2 * RENDEZVOUS_EPOCH_MS });
    await expect(later.candidates(toHigh, never())).resolves.toEqual([]);
    // The other direction, and another pair, find nothing.
    const highItself = dhtOn(network);
    await expect(
      highItself.candidates(await routeOf(world.high, world.low), never()),
    ).resolves.toEqual([]);
    const third = dhtOn(network);
    await expect(
      third.candidates(await routeOf(world.third, world.high), never()),
    ).resolves.toEqual([]);
  });

  it("carry the device's relay endpoints to each paired device, and to no one else", async () => {
    const network = itemNetwork();
    const relayEndpoint = { host: '198.51.100.7', port: 3478 };
    const highDht = dhtOn(network, { relayEndpoints: () => [relayEndpoint] });
    await highDht.advertise([await routeOf(world.high, world.low)], 4343);
    // Hints are one size whether or not they carry a relay.
    expect(new Set(network.items().map((i) => i.v.length))).toEqual(
      new Set([HINTS_PADDED_BYTES + 28]),
    );

    const lowDht = dhtOn(network);
    const found = await lowDht.relayAdverts([await routeOf(world.low, world.high)], never());
    expect([...found.entries()]).toEqual([[world.high.cert.deviceId, [relayEndpoint]]]);
    // The relay's address is not an address of its signaling endpoint.
    await expect(lowDht.candidates(await routeOf(world.low, world.high), never())).resolves.toEqual(
      [{ host: LOCAL, port: 4343 }],
    );

    // A device high published nothing for learns of no relay.
    const thirdDht = dhtOn(network);
    expect(
      (await thirdDht.relayAdverts([await routeOf(world.third, world.high)], never())).size,
    ).toBe(0);
  });

  it('a relay lookup is not repeated on every attempt: found or not, the answer is kept a while', async () => {
    const network = itemNetwork();
    const inner = network.store();
    let reads = 0;
    const counting: IRendezvousItemStore = {
      put: (...args) => inner.put(...args),
      get: (...args) => {
        reads += 1;
        return inner.get(...args);
      },
      close: () => inner.close(),
    };
    let now = NOW;
    const lowDht = dhtOn(network, { now: () => now, stores: [counting] });
    const toHigh = [await routeOf(world.low, world.high)];

    expect((await lowDht.relayAdverts(toHigh, never())).size).toBe(0);
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);
    expect((await lowDht.relayAdverts(toHigh, never())).size).toBe(0);
    expect(reads).toBe(afterFirst);

    // "No relay" is checked again after a while: the peer may have started one since.
    const highDht = dhtOn(network, {
      now: () => now,
      relayEndpoints: () => [{ host: '198.51.100.7', port: 3478 }],
    });
    await highDht.advertise([await routeOf(world.high, world.low)], 4343);
    now += 3 * 60 * 1000;
    expect((await lowDht.relayAdverts(toHigh, never())).size).toBe(1);
    const afterFound = reads;
    expect((await lowDht.relayAdverts(toHigh, never())).size).toBe(1);
    expect(reads).toBe(afterFound);
  });

  it('a tampered record, one signed by another key, or another pair’s record is rejected', async () => {
    const network = itemNetwork();
    const highDht = dhtOn(network);
    const thirdDht = dhtOn(network);
    await highDht.advertise([await routeOf(world.high, world.low)], 4343);
    await thirdDht.advertise([await routeOf(world.third, world.low)], 4444);
    const toHigh = await routeOf(world.low, world.high);
    const lowDht = dhtOn(network);
    const address = await itemAddress(toHigh.rendezvous, 'hints', 'inbound', EPOCH);
    const genuine = network.items().find((i) => hex(i.k) === hex(address.key.publicKey))!;
    const thirds = network.items().find((i) => i !== genuine)!;

    // A byte of the value flipped by a node.
    network.serve((item) => {
      const v = new Uint8Array(item.v);
      v[v.length - 1]! ^= 1;
      return { ...item, v };
    });
    await expect(lowDht.candidates(toHigh, never())).resolves.toEqual([]);

    // A node that re-signs a value under its own key.
    const foreign = await ed25519FromSeed(new Uint8Array(32).fill(7));
    const forged = await signMutableItem(foreign, genuine.salt, genuine.seq, genuine.v);
    network.serve(() => forged);
    await expect(lowDht.candidates(toHigh, never())).resolves.toEqual([]);

    // Another pair's valid record served in its place.
    network.serve(() => thirds);
    await expect(lowDht.candidates(toHigh, never())).resolves.toEqual([]);

    network.serve((item) => item);
    await expect(lowDht.candidates(toHigh, never())).resolves.toEqual([
      { host: LOCAL, port: 4343 },
    ]);
  });

  it('publish times are jittered per pair, within the bound', async () => {
    const toHigh = await routeOf(world.low, world.high);
    const toThird = await routeOf(world.low, world.third);
    const network = itemNetwork();
    const draws = [0.25, 0.9];
    const at: number[] = [];
    vi.useFakeTimers({ now: NOW });
    const dht = new MeshDht({
      stores: [network.store()],
      // What a publish asks for first, as its delay ends.
      addresses: () => {
        at.push(Date.now() - NOW);
        return [LOCAL];
      },
      maxPublishJitterMs: 10_000,
      random: () => draws.shift() ?? 0,
    });
    cleanups.push(() => dht.close());
    await dht.advertise([toHigh, toThird], 4242);
    vi.advanceTimersByTime(2_499);
    expect(at).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(at).toEqual([2_500]);
    vi.advanceTimersByTime(6_499);
    expect(at).toEqual([2_500]);
    vi.advanceTimersByTime(1);
    expect(at).toEqual([2_500, 9_000]);
    await network.holds([...(await recordsOf(toHigh)), ...(await recordsOf(toThird))]);

    expect(publishJitter(10_000, () => 0)).toBe(0);
    expect(publishJitter(10_000, () => 0.9999)).toBeLessThanOrEqual(10_000);
    expect(publishJitter(10_000, () => 5)).toBe(10_000);
    expect(publishJitter(10_000, () => -1)).toBe(0);
    expect(publishJitter(10_000, () => Number.NaN)).toBe(0);
  });

  it('hand on the newest device lists a peer published, for the freshness lookup', async () => {
    const network = itemNetwork();
    const newer = await world.revoking(world.third);
    const highDht = dhtOn(network, { lists: () => ({ revocation: newer }) });
    await highDht.advertise([await routeOf(world.high, world.low)], 4343);
    const lowDht = dhtOn(network);
    await lowDht.advertise([await routeOf(world.low, world.high)], 4242);

    await expect(lowDht.latestLists(never())).resolves.toEqual({
      revocation: [JSON.parse(JSON.stringify(newer))],
    });
  });

  it('hand on every list candidate newest first, and a list too large for one record in chunks', async () => {
    const network = itemNetwork();
    const many = await issueDeviceRevocationList(testIdentity, {
      signingKey: world.signingKey,
      seq: 12,
      issuedAt: NOW,
      revokedDeviceIds: Array.from({ length: 40 }, (_, i) =>
        Buffer.alloc(32, i + 1).toString('base64url'),
      ),
    });
    const forged = { ...many, seq: Number.MAX_SAFE_INTEGER, revokedDeviceIds: [] };
    const highDht = dhtOn(network, { lists: () => ({ revocation: many }) });
    const thirdDht = dhtOn(network, { lists: () => ({ revocation: forged }) });
    await highDht.advertise([await routeOf(world.high, world.low)], 4343);
    await thirdDht.advertise([await routeOf(world.third, world.low)], 4444);
    // Hints and one list chunk from third; hints and several list chunks from high.
    expect(network.items().length).toBeGreaterThan(5);
    const lowDht = dhtOn(network);
    await lowDht.advertise(
      [await routeOf(world.low, world.high), await routeOf(world.low, world.third)],
      4242,
    );

    const found = await lowDht.latestLists(never());
    expect(found?.revocation).toEqual([
      JSON.parse(JSON.stringify(forged)),
      JSON.parse(JSON.stringify(many)),
    ]);
    // Every chunk is one fixed size.
    expect(
      new Set(
        network
          .items()
          .filter((i) => i.v.length > 700)
          .map((i) => i.v.length),
      ).size,
    ).toBe(1);
  });

  it('a paired device that publishes many lists cannot crowd out the one another device published', async () => {
    const networks = Array.from({ length: 6 }, () => itemNetwork());
    const genuine = await world.revoking(world.third);
    const toLowFromHigh = await routeOf(world.high, world.low);
    const toLowFromThird = await routeOf(world.third, world.low);
    const highDht = dhtOn(networks, { lists: () => ({ revocation: genuine }) });
    await highDht.advertise([toLowFromHigh], 4343);
    // `third` publishes a different list claiming a higher seq to every store, in every epoch read.
    let forged = 0;
    await Promise.all(
      [-1, 0, 1].flatMap((skew) =>
        networks.map((network) => {
          forged += 1;
          const claim = { ...genuine, seq: Number.MAX_SAFE_INTEGER - forged };
          const thirdDht = dhtOn(network, {
            now: () => NOW + skew * RENDEZVOUS_EPOCH_MS,
            lists: () => ({ revocation: claim }),
          });
          return thirdDht.advertise([toLowFromThird], 4444);
        }),
      ),
    );
    // Hints and one list chunk per store from high, and per store and epoch from third.
    expect(networks.reduce((n, net) => n + net.items().length, 0)).toBe(12 + 36);
    const lowDht = dhtOn(networks);
    await lowDht.advertise(
      [await routeOf(world.low, world.high), await routeOf(world.low, world.third)],
      4242,
    );

    const found = await lowDht.latestLists(never());
    expect(found?.revocation).toContainEqual(JSON.parse(JSON.stringify(genuine)));
  });

  it('a read that finds the chunks of two versions of a list yields no list', async () => {
    const ids = (fill: number): string[] =>
      Array.from({ length: 40 }, (_, i) => Buffer.alloc(32, fill + i).toString('base64url'));
    const older = await issueDeviceRevocationList(testIdentity, {
      signingKey: world.signingKey,
      seq: 12,
      issuedAt: NOW,
      revokedDeviceIds: ids(1),
    });
    const newer = await issueDeviceRevocationList(testIdentity, {
      signingKey: world.signingKey,
      seq: 13,
      issuedAt: NOW,
      revokedDeviceIds: ids(101),
    });
    const toLow = await routeOf(world.high, world.low);
    const before = itemNetwork();
    const after = itemNetwork();
    await dhtOn(before, { lists: () => ({ revocation: older }) }).advertise([toLow], 4343);
    await dhtOn(after, { lists: () => ({ revocation: newer }) }).advertise([toLow], 4343);
    expect(before.items().length).toBeGreaterThan(2);
    expect(after.items()).toHaveLength(before.items().length);
    // The first chunk is already the newer version's; the others are still the older one's.
    const first = await itemAddress(toLow.rendezvous, 'revocation', 'outbound', EPOCH, 0);
    const firstKey = hex(first.key.publicKey);
    before.serve((item) =>
      hex(item.k) === firstKey ? after.items().find((i) => hex(i.k) === firstKey) : item,
    );
    const lowDht = dhtOn(before);
    await lowDht.advertise([await routeOf(world.low, world.high)], 4242);

    await expect(lowDht.latestLists(never())).resolves.toBeUndefined();
  });
});

describe('pkarr relays', () => {
  it('carry the salt-less form of a record, and a relay cannot forge or tamper with one', async () => {
    const held = new Map<string, Uint8Array>();
    let tamper = false;
    const relay = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PUT') {
        held.set(url, new Uint8Array(init.body as ArrayBuffer));
        return new Response(null, { status: 204 });
      }
      const body = held.get(url);
      if (body === undefined) return new Response(null, { status: 404 });
      const served = new Uint8Array(body);
      if (tamper) served[served.length - 1]! ^= 1;
      return new Response(served, { status: 200 });
    }) as typeof fetch;
    const store = createPkarrRelayStore({
      relays: ['https://one.example', 'https://two.example/'],
      fetch: relay,
    });
    const route = await routeOf(world.low, world.high);
    const address = await itemAddress(route.rendezvous, 'hints', 'outbound', EPOCH);
    const value = new Uint8Array(668).fill(9);
    await store.put(address, value, NOW);

    expect(held.size).toBe(2);
    const body = [...held.values()][0]!;
    const packet = body.subarray(72);
    const seq = Number(new DataView(body.buffer, 64, 8).getBigUint64(0));
    expect(seq).toBe(NOW * 1000);
    expect(body.length).toBeLessThanOrEqual(64 + 8 + 1000);
    expect(decodePkarrPacket(packet)).toEqual(value);
    expect(await store.get(address.key.publicKey, address.salt, never())).toEqual(value);
    // The signature covers exactly the salt-less item.
    expect(hex(await address.key.sign(bep44SignedBytes(undefined, seq, packet)))).toBe(
      hex(body.subarray(0, 64)),
    );

    tamper = true;
    await expect(store.get(address.key.publicKey, address.salt, never())).resolves.toBeUndefined();
    const other = await ed25519FromSeed(new Uint8Array(32).fill(3));
    tamper = false;
    await expect(store.get(other.publicKey, address.salt, never())).resolves.toBeUndefined();
    expect(decodePkarrPacket(encodePkarrPacket(other.publicKey, new Uint8Array(0)))).toEqual(
      new Uint8Array(0),
    );
  });
});

describe('the Mainline DHT store', () => {
  it('puts a salted BEP 44 item and rejects what a node tampered with', async () => {
    let stored: { k: Buffer; salt: Buffer; seq: number; v: Buffer; sig: Buffer } | undefined;
    let tamper = false;
    const fake: IMainlineDht = {
      put: (item, callback) => {
        stored = item;
        callback(null, Buffer.alloc(20), 8);
      },
      get: (_target, _options, callback) => {
        if (stored === undefined) return callback(null, null);
        const v = Buffer.from(stored.v);
        if (tamper) v[0]! ^= 1;
        callback(null, { ...stored, v });
      },
      on: () => undefined,
      destroy: () => undefined,
    };
    const store = await startMainlineDhtStore({ createDht: () => fake });
    const route = await routeOf(world.low, world.high);
    const address = await itemAddress(route.rendezvous, 'hints', 'outbound', EPOCH);
    const value = new Uint8Array(100).fill(5);
    await store.put(address, value, NOW);
    expect(hex(stored!.salt)).toBe(hex(address.salt));
    expect(stored!.seq).toBe(Math.floor(NOW / 1000));
    await expect(store.get(address.key.publicKey, address.salt, never())).resolves.toEqual(
      new Uint8Array(value),
    );
    tamper = true;
    await expect(store.get(address.key.publicKey, address.salt, never())).resolves.toBeUndefined();
    store.close();
  });
});

describe('Nostr signaling', () => {
  it('events carry only ciphertext under keys and kinds that rotate per direction and epoch', async () => {
    const hub = createInMemoryNostrHub();
    let now = NOW;
    const low = nostrOn(hub.pool(), () => now);
    const high = nostrOn(hub.pool(), () => now);
    const toHigh = await routeOf(world.low, world.high);
    const toLow = await routeOf(world.high, world.low);
    low.declarePeers([toHigh]);
    high.declarePeers([toLow]);
    await high.whenIdle();
    const signal = { v: 1, kind: 'hello', from: 'SECRETINSTANCEIDxxxxxx' };

    const first = nextSignal(high);
    low.send(toHigh.outbound, signal);
    await expect(first).resolves.toEqual([toLow.inbound, signal]);
    const back = nextSignal(low);
    high.send(toLow.outbound, signal);
    await expect(back).resolves.toEqual([toHigh.inbound, signal]);
    now += RENDEZVOUS_EPOCH_MS;
    low.declarePeers([toHigh]);
    high.declarePeers([toLow]);
    await high.whenIdle();
    const next = nextSignal(high);
    low.send(toHigh.outbound, signal);
    await expect(next).resolves.toEqual([toLow.inbound, signal]);

    const events = hub.events;
    expect(events).toHaveLength(3);
    expect(new Set(events.map((e) => e.pubkey)).size).toBe(3);
    for (const event of events) {
      expect(event.kind).toBeGreaterThanOrEqual(20_000);
      expect(event.kind).toBeLessThan(30_000);
      expect(event.tags).toEqual([]);
      const plain = Buffer.from(event.content, 'base64').toString('latin1');
      expect(plain).not.toContain('SECRETINSTANCEID');
      expect(plain).not.toContain('hello');
    }
    expectUnnamed(events, [toHigh.inbound, toHigh.outbound]);
  });

  it('drops forged, tampered, replayed, stale and duplicate events', async () => {
    const hub = createInMemoryNostrHub();
    const low = nostrOn(hub.pool());
    const pool = hub.pool();
    // A hostile relay sends a subscriber anything, whatever it asked for.
    let deliver: (event: unknown) => void = () => undefined;
    const errors: Error[] = [];
    const high = nostrOn(
      {
        ...pool,
        subscribe: (filter, onEvent) => {
          deliver = onEvent;
          return pool.subscribe(filter, onEvent);
        },
      },
      () => NOW,
      (error) => errors.push(error),
    );
    const toHigh = await routeOf(world.low, world.high);
    low.declarePeers([toHigh]);
    high.declarePeers([await routeOf(world.high, world.low)]);
    await high.whenIdle();
    const received: unknown[] = [];
    high.onMessage((_topic, data) => received.push(data));
    const first = nextSignal(high);
    low.send(toHigh.outbound, { n: 1 });
    await first;
    const genuine = hub.events[0]!;

    // The same event again (another relay, or a replay).
    deliver(genuine);
    // Content changed: the id and signature no longer match.
    deliver({ ...genuine, content: Buffer.from('forged').toString('base64') });
    // A stale event, re-signed by the pair's key: still too old.
    const secretKey = await toHigh.rendezvous.signingSeed('outbound', EPOCH, 'signal');
    const { finalizeEvent } = await import('nostr-tools/pure');
    deliver(
      finalizeEvent(
        {
          kind: genuine.kind,
          created_at: genuine.created_at - 3_600,
          tags: [],
          content: genuine.content,
        },
        secretKey,
      ),
    );
    // What the pair sealed, signed by a key that is not the pair's, and then claiming to be the pair's.
    const foreign = finalizeEvent(
      { kind: genuine.kind, created_at: genuine.created_at, tags: [], content: genuine.content },
      new Uint8Array(32).fill(1),
    );
    deliver(foreign);
    deliver({ ...foreign, pubkey: genuine.pubkey });
    // Events are taken in order: once a later signal arrives, every one above has been decided.
    const later = nextSignal(high);
    low.send(toHigh.outbound, { n: 2 });
    await later;
    expect(received).toEqual([{ n: 1 }, { n: 2 }]);
    expect(errors).toEqual([]);
  });
});

// ── End to end, two devices, through in-process fakes ──────────────────────────────────────────

interface IInternetDevice {
  readonly node: DeviceMeshNode;
  readonly relay: DiscoveringMeshRelay;
}

interface IInternetDeviceOptions extends Pick<
  IDiscoveringMeshRelayOptions,
  'relay' | 'connect' | 'probeTimeoutMs' | 'admissionTimeoutMs'
> {
  readonly network: IWatchedItemNetwork;
  readonly nostr?: INostrRelayPool;
  /** What this device publishes as its addresses. */
  readonly addresses: () => readonly string[];
  readonly lists?: IMeshDhtOptions['lists'];
  readonly freshness?: boolean;
  readonly identity?: ReturnType<IMeshTestWorld['identity']>;
}

/** WebRTC over loopback alone, whatever networks this machine is on. */
function loopbackDataChannel(): IDataChannelModule {
  const { PeerConnection } = loadDataChannel();
  return {
    PeerConnection: class extends PeerConnection {
      public constructor(name: string, config: INdcConfig) {
        const bound = { ...config, bindAddress: LOCAL };
        super(name, bound);
      }
    },
  };
}

/**
 * Devices on networks that do not reach each other: a socket toward the address one publishes
 * (TEST-NET-1, RFC 5737) never opens, however long the other waits.
 */
const APART = {
  addresses: () => ['192.0.2.1'],
  connect: (): IWebSocketLike => ({
    readyState: 0,
    send: () => undefined,
    close: () => undefined,
    on: () => undefined,
  }),
  probeTimeoutMs: 1,
};

/** A device that signals its peers only once its own records are stored. */
async function internetDevice(
  device: IMeshTestDevice,
  options: IInternetDeviceOptions,
): Promise<IInternetDevice> {
  const { network, nostr, addresses, lists, freshness, identity, ...discovery } = options;
  const dht = dhtOn(network, { addresses, ...(lists !== undefined ? { lists } : {}) });
  let newest: IFetchedLists | undefined;
  const relay = new DiscoveringMeshRelay({
    probeTimeoutMs: NEVER_MS,
    admissionTimeoutMs: NEVER_MS,
    now: () => NOW,
    ...discovery,
    ...(nostr !== undefined ? { signaling: [nostrOn(nostr)] } : {}),
    listener: await startMeshLanListener({ host: LOCAL }),
    sources: [dht],
    advertisers: [
      {
        advertise: async (routes, port) => {
          await dht.advertise(routes, port);
          // Read ahead: a handshake gives a lookup seconds, which a busy machine can outlast.
          if (freshness === true) newest = await dht.latestLists(never());
        },
        close: () => dht.close(),
      },
    ],
  });
  const node = new DeviceMeshNode({
    cryptoContext: testIdentity,
    identity: identity ?? world.identity(device),
    sessionDescriptor: device.session,
    localPolicy: ALL_CAPABILITIES,
    relay,
    connectTimeoutMs: NEVER_MS,
    handshakeTimeoutMs: NEVER_MS,
    loadDataChannel: loopbackDataChannel,
    now: () => NOW,
    ...(freshness === true ? { fetchLatestLists: () => Promise.resolve(newest) } : {}),
  });
  cleanups.push(
    () => node.stop(),
    () => relay.close(),
  );
  return { node, relay };
}

/** Each of two devices asks for its connection to the other. */
function dial(
  a: IInternetDevice,
  b: IInternetDevice,
): [Promise<IDeviceMeshLink>, Promise<IDeviceMeshLink>] {
  return [a.node.connect(b.node.deviceId, NEVER_MS), b.node.connect(a.node.deviceId, NEVER_MS)];
}

function nextMessage(link: IDeviceMeshLink): Promise<string> {
  return new Promise((resolve) => {
    const off = link.onMessage((body) => {
      off();
      resolve(body);
    });
  });
}

describe('two devices beyond the local network', () => {
  it('find each other in DHT records and connect directly', async () => {
    const network = itemNetwork();
    const high = await internetDevice(world.high, { network, addresses: () => [LOCAL] });
    const toLow = await routeOf(world.high, world.low);
    const lookedInVain = new Promise<void>((resolve) => {
      high.relay.onAbsent((topic) => {
        if (topic === toLow.outbound) resolve();
      });
    });
    await high.node.start();
    // High's records are stored and its first look for low is over, so its next signal looks again.
    await lookedInVain;
    const low = await internetDevice(world.low, { network, addresses: () => [LOCAL] });
    await low.node.start();

    const [atLow, atHigh] = await Promise.all(dial(low, high));
    expect(atLow.admission.deviceId).toBe(world.high.cert.deviceId);
    const received = nextMessage(atHigh);
    atLow.send('found through the DHT');
    await expect(received).resolves.toBe('found through the DHT');
  });

  it('on two networks whose addresses do not reach each other, Nostr carries the signaling', async () => {
    const network = itemNetwork();
    const hub = createInMemoryNostrHub();
    const high = await internetDevice(world.high, { network, nostr: hub.pool(), ...APART });
    const low = await internetDevice(world.low, { network, nostr: hub.pool(), ...APART });
    await Promise.all([low.node.start(), high.node.start()]);

    const [atLow, atHigh] = await Promise.all(dial(low, high));
    const received = nextMessage(atHigh);
    atLow.send('signaled over Nostr');
    await expect(received).resolves.toBe('signaled over Nostr');

    // What the relays saw names no device and none of the pair's relay inbox topics.
    expect(hub.events.length).toBeGreaterThan(2);
    const route = await routeOf(world.low, world.high);
    expectUnnamed(hub.events, [route.inbound, route.outbound]);
  });

  it('Nostr relays that drop signals are set aside for the self-hosted relay', async () => {
    // Time runs, and the test can push it to where a deadline has passed.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const admissionTimeoutMs = 1_500;
    const network = itemNetwork();
    const hub = createInMemoryMeshRelayHub();
    let dropped = 0;
    let greeted = (): void => undefined;
    const allGreeted = new Promise<void>((resolve) => (greeted = resolve));
    const silent: INostrRelayPool = {
      publish: () => {
        dropped += 1;
        // Each of the two devices greets both its peers as it starts.
        if (dropped === 4) greeted();
        return Promise.resolve(true);
      },
      subscribe: () => ({ close: () => undefined }),
      close: () => undefined,
    };
    const options = { network, nostr: silent, ...APART, admissionTimeoutMs };
    const high = await internetDevice(world.high, { ...options, relay: hub.connect() });
    const low = await internetDevice(world.low, { ...options, relay: hub.connect() });
    await Promise.all([low.node.start(), high.node.start()]);
    await allGreeted;
    vi.advanceTimersByTime(admissionTimeoutMs);

    const [atLow] = await Promise.all(dial(low, high));
    expect(atLow.admission.deviceId).toBe(world.high.cert.deviceId);
    expect(dropped).toBe(4);
  });

  it('a discovery result grants nothing: a stranger holding the pair’s public keys is refused', async () => {
    // The strongest discovery attacker: it has the pair's Nostr keys (as if a relay could compute
    // them) and answers as the peer, with a device of another roster. It never ends the link, so
    // whatever ends it is the device's own doing.
    const network = itemNetwork();
    const hub = createInMemoryNostrHub();
    const low = await internetDevice(world.low, { network, nostr: hub.pool(), ...APART });
    const attacker = nostrOn(hub.pool());
    const asHigh = await routeOf(world.high, world.low);
    attacker.declarePeers([asHigh]);
    const instance = 'AAAAAAAAAAAAAAAAAAAAAA';
    const impostor = stranger.high;
    let rogue: MeshPeerLink | undefined;
    attacker.onMessage((_topic, data) => {
      const signal = data as { kind: string; from: string; cid: string; sdp?: string };
      if (signal.kind === 'hello') {
        attacker.send(asHigh.outbound, { v: 1, kind: 'hello', from: instance });
      } else if (signal.kind === 'offer') {
        rogue = new MeshPeerLink({
          role: 'answerer',
          createPeer: () => new RtcPeer({ loadDataChannel: loopbackDataChannel }),
          sendSignal: (s) =>
            attacker.send(asHigh.outbound, {
              v: 1,
              from: instance,
              to: signal.from,
              cid: signal.cid,
              ...s,
            }),
          startHandshake: (binding) => {
            const own = startDeviceHandshake(testIdentity, {
              role: 'responder',
              identity: stranger.identity(impostor),
              sessionDescriptor: impostor.session,
              localFingerprint: binding.localFingerprint,
              remoteFingerprint: binding.remoteFingerprint,
              locality: 'another-host',
              localPolicy: ALL_CAPABILITIES,
              send: binding.send,
              now: () => NOW,
              timeoutMs: NEVER_MS,
            });
            return {
              ...own,
              result: new Promise((resolve) => own.result.then(resolve, () => undefined)),
              onFrame: (frame) => {
                const kind = (frame as { t?: unknown } | undefined)?.t;
                // Without the pair's secret, the best proofs it has are the ones it is sent.
                if (kind === undefined || kind === 'dh-nonce') own.onFrame(frame);
                else binding.send(frame);
              },
            };
          },
          connectTimeoutMs: NEVER_MS,
          onAdmitted: () => undefined,
          onEnded: () => undefined,
        });
        cleanups.push(() => rogue?.close());
        rogue.onSignal({ kind: 'offer', sdp: signal.sdp! });
      } else if (signal.kind === 'ice') {
        rogue?.onSignal({ kind: 'ice', candidate: (data as { candidate: never }).candidate });
      }
    });
    const admitted: IDeviceMeshLink[] = [];
    low.node.onLink((link) => admitted.push(link));
    await attacker.whenIdle();
    await low.node.start();

    await expect(low.node.connect(world.high.cert.deviceId, NEVER_MS)).rejects.toMatchObject({
      end: 'handshake',
      cause: { reason: 'pre-proof-failed' },
    });
    expect(admitted).toEqual([]);
  });

  it('a revocation published by another device is seen before admission, and the revoked device is refused even when it publishes a forged newer list', async () => {
    const network = itemNetwork();
    const hub = createInMemoryNostrHub();
    const revokingThird = await world.revoking(world.third);
    // high holds the newer list and hands it on; low has not seen it.
    const high = await internetDevice(world.high, {
      network,
      ...APART,
      identity: world.identity(world.high, { revocation: revokingThird }),
      lists: () => ({ revocation: revokingThird }),
    });
    // The device being revoked publishes a forged "newer" list to hide the real one.
    const forged = { ...revokingThird, seq: Number.MAX_SAFE_INTEGER, revokedDeviceIds: [] };
    const third = await internetDevice(world.third, {
      network,
      nostr: hub.pool(),
      ...APART,
      lists: () => ({ revocation: forged }),
    });
    await Promise.all([high.node.start(), third.node.start()]);
    await network.holds([
      ...(await recordsOf(await routeOf(world.high, world.low), revokingThird)),
      ...(await recordsOf(await routeOf(world.third, world.low), forged)),
    ]);
    const low = await internetDevice(world.low, {
      network,
      nostr: hub.pool(),
      ...APART,
      freshness: true,
    });
    const admitted: IDeviceMeshLink[] = [];
    low.node.onLink((link) => admitted.push(link));
    await low.node.start();

    const results = await Promise.allSettled(dial(low, third));
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(admitted).toEqual([]);
    // low adopted the newer list, and dropped the revoked device.
    expect(low.node.roleFor(world.third.cert.deviceId)).toBeUndefined();
  });

  it('without the freshness lookup the same device would have been admitted', async () => {
    const network = itemNetwork();
    const hub = createInMemoryNostrHub();
    const low = await internetDevice(world.low, { network, nostr: hub.pool(), ...APART });
    const third = await internetDevice(world.third, { network, nostr: hub.pool(), ...APART });
    await Promise.all([low.node.start(), third.node.start()]);
    const [atLow] = await Promise.all(dial(low, third));
    expect(atLow.admission.deviceId).toBe(world.third.cert.deviceId);
  });
});
