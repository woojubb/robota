/**
 * The device lists a DHT client has read when a device handshake asks for them: they count whatever
 * became of the lookup that is still running, and the handshake waits no longer for it.
 */
import {
  FRESHNESS_LOOKUP_MS,
  createIdentityContext,
  derivePairRendezvous,
  rendezvousEpoch,
  startDeviceHandshake,
  type IDeviceHandshakeController,
} from '@robota-sdk/agent-remote-pairing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MeshDht } from '../mesh-dht.js';
import { createInMemoryItemNetwork, type IRendezvousItemStore } from '../mesh-item-store.js';
import { chunkJson, itemAddress } from '../mesh-records.js';
import {
  ALL_CAPABILITIES,
  buildMeshWorld,
  type IMeshTestDevice,
  type IMeshTestWorld,
} from './mesh-fixtures.js';

import type { IMeshPeerRoute } from '../mesh-discovery.js';

const testIdentity = createIdentityContext('test-product');
const NOW = Date.UTC(2026, 0, 15, 12, 30);
const EPOCH = rendezvousEpoch(NOW);
const never = (): AbortSignal => new AbortController().signal;

let world: IMeshTestWorld;
/** What high published for low: the newer list, which revokes third. */
let revoking: unknown;
let holdsList: IRendezvousItemStore;
let toHigh: IMeshPeerRoute;
let toThird: IMeshPeerRoute;
let dht: MeshDht | undefined;

async function routeOf(own: IMeshTestDevice, peer: IMeshTestDevice): Promise<IMeshPeerRoute> {
  const rendezvous = await derivePairRendezvous(testIdentity, {
    ownKaPrivateKey: own.ka.privateKey,
    own: own.cert,
    peerDeviceId: peer.cert.deviceId,
    lists: world.identity(own),
  });
  return { deviceId: peer.cert.deviceId, ...(await rendezvous.relayInbox()), rendezvous };
}

beforeAll(async () => {
  world = await buildMeshWorld(NOW);
  toHigh = await routeOf(world.low, world.high);
  toThird = await routeOf(world.low, world.third);
  const list = await world.revoking(world.third);
  revoking = JSON.parse(JSON.stringify(list));
  holdsList = createInMemoryItemNetwork().store();
  const { rendezvous } = await routeOf(world.high, world.low);
  for (const [chunk, plaintext] of (await chunkJson({ r: list })).entries()) {
    await holdsList.put(
      await itemAddress(rendezvous, 'revocation', 'outbound', EPOCH, chunk),
      await rendezvous.sealRecord(plaintext, EPOCH, 'revocation'),
      NOW,
    );
  }
});

// A deadline passes only when a case moves the clock, so real crypto never races it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  dht?.close();
  vi.useRealTimers();
});

/** Low's DHT client over `stores`, looking for the lists of `routes`. */
async function lowDht(
  stores: readonly IRendezvousItemStore[],
  routes: readonly IMeshPeerRoute[],
): Promise<MeshDht> {
  dht = new MeshDht({ stores, addresses: () => [], now: () => NOW });
  await dht.advertise(routes, 4242);
  return dht;
}

const hanging = (): Promise<never> => new Promise(() => undefined);

describe('the device lists already read', () => {
  it('refuse a peer they revoke when the lookup of its handshake runs out of time', async () => {
    let get = holdsList.get;
    const store: IRendezvousItemStore = { ...holdsList, get: (...args) => get(...args) };
    const reader = await lowDht([store], [toHigh, toThird]);
    await expect(reader.latestLists(never())).resolves.toEqual({ revocation: [revoking] });
    get = hanging;

    const peers: Partial<Record<'low' | 'third', IDeviceHandshakeController>> = {};
    const channel = (to: 'low' | 'third') => (frame: unknown) =>
      queueMicrotask(() => peers[to]?.onFrame(JSON.parse(JSON.stringify(frame))));
    const side = (device: IMeshTestDevice) => ({
      identity: world.identity(device),
      sessionDescriptor: device.session,
      locality: 'another-host' as const,
      localPolicy: ALL_CAPABILITIES,
      now: () => NOW,
    });
    const verdict = await new Promise<{ readonly result: Promise<unknown> }>((lookupStarted) => {
      peers.low = startDeviceHandshake(testIdentity, {
        ...side(world.low),
        role: 'initiator',
        expectedPeerDeviceId: world.third.cert.deviceId,
        localFingerprint: 'sha-256 AA',
        remoteFingerprint: 'sha-256 BB',
        send: channel('third'),
        fetchLatestLists: (signal) => {
          lookupStarted({ result: peers.low!.result });
          return reader.latestLists(signal);
        },
      });
      peers.third = startDeviceHandshake(testIdentity, {
        ...side(world.third),
        role: 'responder',
        localFingerprint: 'sha-256 BB',
        remoteFingerprint: 'sha-256 AA',
        send: channel('low'),
      });
      peers.third.result.catch(() => undefined);
    });
    const refused = expect(verdict.result).rejects.toMatchObject({
      reason: 'chain',
      chain: { reason: 'revoked' },
    });
    await vi.advanceTimersByTimeAsync(FRESHNESS_LOOKUP_MS);
    await refused;
  });

  it('are returned when the lookup ends while another store has not answered', async () => {
    let opened = (): void => undefined;
    const listOpened = new Promise<void>((resolve) => (opened = resolve));
    const { rendezvous } = toHigh;
    const watched: IMeshPeerRoute = {
      ...toHigh,
      rendezvous: {
        ...rendezvous,
        openRecord: async (...args) => {
          const record = await rendezvous.openRecord(...args);
          opened();
          return record;
        },
      },
    };
    const reader = await lowDht([holdsList, { ...holdsList, get: hanging }], [watched]);
    const lookup = new AbortController();
    const lists = reader.latestLists(lookup.signal);
    await listOpened;
    // The rest of that read is synchronous or a microtask away.
    await new Promise((resolve) => setImmediate(resolve));
    lookup.abort();

    await expect(lists).resolves.toEqual({ revocation: [revoking] });
  });

  it('are not taken back by a later lookup that finds nothing', async () => {
    let get = holdsList.get;
    const store: IRendezvousItemStore = { ...holdsList, get: (...args) => get(...args) };
    const reader = await lowDht([store], [toHigh]);
    await expect(reader.latestLists(never())).resolves.toEqual({ revocation: [revoking] });
    get = () => Promise.resolve(undefined);

    await expect(reader.latestLists(never())).resolves.toEqual({ revocation: [revoking] });
  });
});
