/**
 * This device's endpoint in the user's device mesh, from the identity `/devices` keeps under
 * the configured devices directory and the private keys in the credential store.
 *
 * Opening it announces this device at its peers' relay inboxes and lets a peer device connect;
 * every connection is admitted by the device handshake before anything but the handshake crosses it.
 * Beyond the local network it can publish and look up rendezvous records on the Mainline DHT and
 * signal over public Nostr relays; those are candidates and carriers only, and before a remote
 * admission the lists other devices published there are looked up for a newer revocation. Where no
 * direct path works, a connection is relayed by a TURN relay a paired device runs, then by the
 * user's own TURN servers, and otherwise refused with an error saying a relay device is needed.
 * Lists a peer hands over during a handshake are saved only when they verify for this device and are
 * newer than the ones held, so a peer can bring a revocation but never roll one back.
 */
import { isIPv4 } from 'node:net';
import { join } from 'node:path';

import {
  signSessionDescriptor,
  type IDeviceHandshakeIdentity,
  type IListUpdate,
  type ISessionDescriptor,
  type TDeviceCapability,
} from '@robota-sdk/agent-remote-pairing';
import {
  DeviceMeshNode,
  MeshDht,
  MeshTurnRelay,
  NostrMeshRelay,
  createNostrRelayPool,
  createPkarrRelayStore,
  localInterfaceAddresses,
  startLanMeshRelay,
  startMainlineDhtStore,
  type DiscoveringMeshRelay,
  type IDeviceMeshNodeOptions,
  type IDeviceMeshRelayOptions,
  type IIceServer,
  type IMeshMdnsOptions,
  type IMeshRelayEndpoint,
  type IMeshRelay,
  type INostrRelayPool,
  type IRendezvousItemStore,
} from '@robota-sdk/agent-transport/webrtc';

import { withExclusiveFileLock } from '../credentials/exclusive-file-lock.js';
import { createFileMeshAddressCache } from './address-cache.js';
import { DeviceIdentityError } from './device-identity-error.js';
import { loadDevicePrivateKeys } from './identity-keys.js';
import { checked } from './identity-lists.js';
import type { IMeshInternetSettings } from './mesh-internet-settings.js';
import {
  readIdentityState,
  writeIdentityState,
  type IDeviceIdentityState,
} from './identity-state.js';

import type { ICredentialStore } from '@robota-sdk/agent-core';
import type { IIdentityContext } from '@robota-sdk/agent-remote-pairing';
import type { IOperatorApprover } from '@robota-sdk/agent-interface/session-mobility';

/**
 * What a peer may ask of this device unless the settings say otherwise. Files and hand-offs still
 * need the operator's yes to each one; delegating, observing and driving are never offered by default.
 */
export const DEFAULT_MESH_POLICY: readonly TDeviceCapability[] = [
  'file',
  'handoff',
  'message',
  'presence',
];

export interface IOpenDeviceMeshOptions {
  /** the configured user storage root of the `HOME` this device runs under. */
  readonly root: string;
  readonly cryptoContext: IIdentityContext;
  readonly credentialServiceNamespace: string;
  readonly store: ICredentialStore;
  /** The user's own relay, the last way signals travel. Absent: the local network finds peers. */
  readonly relay?: IMeshRelay;
  /**
   * Look for peers on the local network before the relay: the addresses that worked last (kept
   * under the devices directory), then mDNS. Absent: the relay only, or with no relay, the defaults.
   */
  readonly lan?: IDeviceMeshLanOptions;
  /**
   * Look for peers beyond the local network too: rendezvous records on the DHT (or pkarr relays)
   * after mDNS, and Nostr signaling before the self-hosted relay. Absent: none of it.
   */
  readonly internet?: IDeviceMeshInternetOptions;
  /** Asked before a peer may use a capability that needs the operator; absent → such requests are refused. */
  readonly operatorApprover?: IOperatorApprover;
  readonly localPolicy?: readonly TDeviceCapability[];
  readonly iceServers?: readonly IIceServer[];
  /** The WebRTC implementation; the transport's own when absent. */
  readonly loadDataChannel?: IDeviceMeshNodeOptions['loadDataChannel'];
  /** How long one attempt to connect may take, and the handshake in it; the transport's own limits when absent. */
  readonly connectTimeoutMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly now?: () => number;
  /**
   * How saving the lists a peer handed over ended, once for each time one did. They are in force
   * here before that, and outlive this endpoint only once they are saved.
   */
  readonly onListsSaved?: (outcome: TListsSaved) => void;
  /**
   * A list a peer handed over that could not be saved, or a periodic refresh that failed. The
   * endpoint keeps running either way; this is where the failure becomes visible.
   */
  readonly onError?: (error: unknown) => void;
}

/** `unchanged`: the lists kept were as new already. `failed`: `onError` was told why. */
export type TListsSaved = 'saved' | 'unchanged' | 'failed';

export interface IDeviceMeshLanOptions {
  /** The address this device's direct signaling endpoint binds; default: every interface. */
  readonly host?: string;
  /** mDNS options, or `false` to find peers only at remembered addresses. */
  readonly mdns?: IMeshMdnsOptions | false;
  /** Something on the local network could not be used; the relay still is. */
  readonly onError?: (error: Error) => void;
}

export interface IDeviceMeshInternetOptions {
  /** From `parseMeshInternetSettings`. */
  readonly settings: IMeshInternetSettings;
  /** Test seam: where records go (default: the DHT, else the pkarr relays, per the settings). */
  readonly stores?: readonly IRendezvousItemStore[];
  /** Test seam: the Nostr relays (default: the settings' relays). */
  readonly nostrPool?: INostrRelayPool;
  /** Test seam: the longest delay before a pair's records are published. */
  readonly maxPublishJitterMs?: number;
  /** A record or signal could not be published; the other ways still work. */
  readonly onError?: (error: Error) => void;
}

interface IInternetParts {
  readonly dht?: MeshDht;
  readonly nostr?: NostrMeshRelay;
  /** The relay this device runs for its paired devices. */
  readonly turn?: MeshTurnRelay;
}

/** Where paired devices reach this device's relay. */
function relayEndpoints(
  internet: IDeviceMeshInternetOptions,
  turn: MeshTurnRelay,
): readonly IMeshRelayEndpoint[] {
  const { publicAddress, host } = internet.settings.relay;
  const port = turn.endpoint.port;
  if (publicAddress !== undefined) return [{ host: publicAddress, port }];
  if (host !== undefined && host !== '0.0.0.0') return [{ host, port }];
  // The relay listens on IPv4 only.
  return localInterfaceAddresses()
    .filter((address) => isIPv4(address))
    .map((address) => ({ host: address, port }));
}

/**
 * Close what a failed open had started, and wait for every close that says when it is done, so that
 * whoever is told of the failure can open again. A close that fails too never replaces that failure.
 */
async function closeStarted(...closes: readonly (() => void | Promise<void>)[]): Promise<void> {
  await Promise.allSettled(closes.map(async (close) => close()));
}

function closeInternet(parts: IInternetParts): Promise<void> {
  return closeStarted(
    () => parts.dht?.close(),
    () => parts.nostr?.close(),
    () => parts.turn?.close(),
  );
}

async function recordStores(internet: IDeviceMeshInternetOptions): Promise<IRendezvousItemStore[]> {
  if (internet.stores !== undefined) return [...internet.stores];
  if (internet.settings.dht) {
    try {
      return [
        await startMainlineDhtStore({
          ...(internet.onError !== undefined ? { onError: internet.onError } : {}),
        }),
      ];
    } catch (error) {
      // allow-fallback: without the DHT the pkarr relays, if any, carry the records
      internet.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }
  return internet.settings.pkarrRelays.length > 0
    ? [createPkarrRelayStore({ relays: internet.settings.pkarrRelays })]
    : [];
}

/** What to change when this device's relay cannot listen, by why it cannot. */
function relayBindRemedy(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause instanceof Error ? (cause as NodeJS.ErrnoException).code : undefined;
  const off = 'or set `relay.serve` to false.';
  if (code === 'EADDRNOTAVAIL') {
    return `Set \`transports.mesh.options.relay.host\` to an address of this machine, or remove it, ${off}`;
  }
  if (code === 'EACCES') {
    return `Choose a \`transports.mesh.options.relay.port\` from 1024, ${off}`;
  }
  return `Choose another \`transports.mesh.options.relay.port\`, ${off}`;
}

async function startInternet(
  cryptoContext: IIdentityContext,
  internet: IDeviceMeshInternetOptions,
  directory: string,
): Promise<IInternetParts> {
  const onError = internet.onError;
  const { relay } = internet.settings;
  let turn: MeshTurnRelay | undefined;
  if (relay.serve) {
    try {
      turn = await MeshTurnRelay.start({
        port: relay.port,
        ...(relay.host !== undefined ? { host: relay.host } : {}),
        ...(relay.publicAddress !== undefined ? { relayAddress: relay.publicAddress } : {}),
        ...(relay.relayPorts !== undefined ? { relayPorts: relay.relayPorts } : {}),
        allowPrivatePeers: relay.allowPrivatePeers,
        ...(onError !== undefined ? { onError } : {}),
      });
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}. ${relayBindRemedy(error)}`,
        { cause: error },
      );
    }
  }
  let stores: IRendezvousItemStore[];
  try {
    stores = await recordStores(internet);
  } catch (error) {
    await closeInternet(turn !== undefined ? { turn } : {});
    throw error;
  }
  const dht =
    stores.length === 0
      ? undefined
      : new MeshDht({
          stores,
          addresses: localInterfaceAddresses,
          // Only the pair can open a hints record, so the relay's address reaches paired devices only.
          ...(turn !== undefined ? { relayEndpoints: () => relayEndpoints(internet, turn) } : {}),
          ...(internet.maxPublishJitterMs !== undefined
            ? { maxPublishJitterMs: internet.maxPublishJitterMs }
            : {}),
          // The lists on disk are the newest this device holds, whoever handed them over.
          lists: () => {
            const state = readIdentityState(cryptoContext, directory);
            return state === undefined
              ? undefined
              : { revocation: state.revocation, signingKeyRevocation: state.signingKeyRevocation };
          },
          ...(onError !== undefined ? { onError } : {}),
        });
  try {
    const pool =
      internet.nostrPool ??
      (internet.settings.nostrRelays.length > 0
        ? createNostrRelayPool(internet.settings.nostrRelays)
        : undefined);
    const nostr =
      pool === undefined
        ? undefined
        : new NostrMeshRelay({ pool, ...(onError !== undefined ? { onError } : {}) });
    return {
      ...(dht !== undefined ? { dht } : {}),
      ...(nostr !== undefined ? { nostr } : {}),
      ...(turn !== undefined ? { turn } : {}),
    };
  } catch (error) {
    await closeInternet({
      ...(dht !== undefined ? { dht } : {}),
      ...(turn !== undefined ? { turn } : {}),
    });
    throw error;
  }
}

function randomSessionId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

/** Save lists adopted in a handshake: only newer ones, only from this device's signing key, only if they verify. */
export async function saveAdoptedLists(
  cryptoContext: IIdentityContext,
  directory: string,
  withinRoot: string | undefined,
  update: IListUpdate,
  now: number,
): Promise<boolean> {
  return withExclusiveFileLock(join(directory, 'identity.lock'), async () => {
    const current = readIdentityState(cryptoContext, directory);
    if (current === undefined) return false;
    const signingKeyId = current.signingKeyCertificate.signingKeyId;
    const next: IDeviceIdentityState = {
      ...current,
      ...(update.roster !== undefined &&
      update.roster.signingKeyId === signingKeyId &&
      update.roster.seq > current.roster.seq
        ? { roster: update.roster }
        : {}),
      ...(update.revocation !== undefined &&
      update.revocation.signingKeyId === signingKeyId &&
      update.revocation.seq > current.revocation.seq
        ? { revocation: update.revocation }
        : {}),
      ...(update.signingKeyRevocation !== undefined &&
      update.signingKeyRevocation.seq > current.signingKeyRevocation.seq
        ? { signingKeyRevocation: update.signingKeyRevocation }
        : {}),
    };
    if (
      next.roster === current.roster &&
      next.revocation === current.revocation &&
      next.signingKeyRevocation === current.signingKeyRevocation
    ) {
      return false;
    }
    // Refuses — and saves nothing — when the lists do not verify for this device, e.g. revoke it.
    const state = await checked(cryptoContext, next, now);
    writeIdentityState(directory, state, withinRoot);
    return true;
  });
}

/** How often a running endpoint picks up lists saved since it opened. */
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
/** A session descriptor is renewed once less than this is left. */
const DESCRIPTOR_RENEW_MS = 60 * 60 * 1000;

export interface IDeviceMeshEndpoint {
  readonly node: DeviceMeshNode;
  /**
   * Put lists saved since the endpoint opened — reissued by this device, or handed over by a peer —
   * in force, and renew the session descriptor before it expires. Also runs periodically.
   */
  refresh(): Promise<void>;
  close(): void;
}

interface IDeviceKeys {
  readonly signPrivateKey: CryptoKey;
  readonly kaPrivateKey: CryptoKey;
}

function handshakeIdentity(
  state: IDeviceIdentityState,
  keys: IDeviceKeys,
): IDeviceHandshakeIdentity {
  return {
    masterPublicKey: state.masterPublicKey,
    signingKeyCertificate: state.signingKeyCertificate,
    deviceCertificate: state.deviceCertificate,
    signPrivateKey: keys.signPrivateKey,
    kaPrivateKey: keys.kaPrivateKey,
    roster: state.roster,
    revocation: state.revocation,
    signingKeyRevocation: state.signingKeyRevocation,
    marks: state.marks,
  };
}

/** Open and start this device's mesh endpoint. Throws when the device has no usable identity. */
export async function openDeviceMesh(
  options: IOpenDeviceMeshOptions,
): Promise<IDeviceMeshEndpoint> {
  const now = options.now ?? Date.now;
  const directory = join(options.root, 'devices');
  const state = readIdentityState(options.cryptoContext, directory);
  if (state === undefined) {
    throw new DeviceIdentityError(
      'this device has no identity yet; run `/devices join` to join your other devices, or `/devices init` on your first device',
    );
  }
  const keys = await loadDevicePrivateKeys(
    options.store,
    options.credentialServiceNamespace,
    state.deviceCertificate,
  );
  if (keys === undefined) {
    throw new DeviceIdentityError(
      "this device's private keys are missing from the credential store",
    );
  }
  const deviceId = state.deviceCertificate.deviceId;
  const describe = (): Promise<ISessionDescriptor> =>
    signSessionDescriptor(options.cryptoContext, {
      signPrivateKey: keys.signPrivateKey,
      deviceId,
      sessionId: randomSessionId(),
      startedAt: now(),
    });
  let descriptor = await describe();
  const internet =
    options.internet === undefined
      ? {}
      : await startInternet(options.cryptoContext, options.internet, directory);
  // Beyond the local network needs the direct endpoint too: DHT records point at it. Without a relay
  // of the user's own, the local network is the way left.
  const lan: IDeviceMeshLanOptions | undefined =
    options.lan ??
    (options.internet !== undefined
      ? { mdns: false as const }
      : options.relay === undefined
        ? {}
        : undefined);
  const direct: IDeviceMeshLanOptions = lan ?? {};
  /** The relay started here, and so closed here; one the caller gave is the caller's to close. */
  let started: DiscoveringMeshRelay | undefined;
  let relay: IMeshRelay;
  if (lan === undefined && options.relay !== undefined) {
    relay = options.relay;
  } else {
    try {
      started = await startLanMeshRelay({
        ...(options.relay !== undefined ? { relay: options.relay } : {}),
        cache: createFileMeshAddressCache(directory, { withinRoot: options.root, now }),
        ...(direct.host !== undefined ? { host: direct.host } : {}),
        ...(direct.mdns !== undefined ? { mdns: direct.mdns } : {}),
        ...((direct.onError ?? options.onError) !== undefined
          ? { onError: direct.onError ?? options.onError }
          : {}),
        internet: {
          ...(internet.dht !== undefined ? { dht: internet.dht } : {}),
          ...(internet.nostr !== undefined ? { signaling: [internet.nostr] } : {}),
        },
      });
    } catch (error) {
      await closeInternet(internet);
      throw error;
    }
    relay = started;
  }
  const dht = internet.dht;
  const settings = options.internet?.settings;
  const relays: IDeviceMeshRelayOptions | undefined =
    settings === undefined
      ? undefined
      : {
          ...(dht !== undefined
            ? { advertised: (peers, signal) => dht.relayAdverts(peers, signal) }
            : {}),
          configured: settings.turnServers,
          relayOnly: settings.relayOnly,
        };
  // Everything started so far is closed again if the endpoint cannot be opened.
  let node: DeviceMeshNode | undefined;
  try {
    node = new DeviceMeshNode({
      cryptoContext: options.cryptoContext,
      identity: handshakeIdentity(state, keys),
      sessionDescriptor: descriptor,
      localPolicy: options.localPolicy ?? DEFAULT_MESH_POLICY,
      relay,
      ...(options.operatorApprover !== undefined
        ? { operatorApprover: options.operatorApprover }
        : {}),
      onListsAdopted: (update) => {
        void saveAdoptedLists(options.cryptoContext, directory, options.root, update, now()).then(
          (saved) => options.onListsSaved?.(saved ? 'saved' : 'unchanged'),
          (error: unknown) => {
            // A list that cannot be saved is adopted again from the next peer that has it; say so meanwhile.
            options.onError?.(error);
            options.onListsSaved?.('failed');
          },
        );
      },
      ...(dht !== undefined ? { fetchLatestLists: (signal) => dht.latestLists(signal) } : {}),
      ...(options.iceServers !== undefined ? { iceServers: options.iceServers } : {}),
      ...(relays !== undefined ? { relays } : {}),
      ...(internet.turn !== undefined ? { relayServer: internet.turn } : {}),
      ...(options.loadDataChannel !== undefined
        ? { loadDataChannel: options.loadDataChannel }
        : {}),
      ...(options.connectTimeoutMs !== undefined
        ? { connectTimeoutMs: options.connectTimeoutMs }
        : {}),
      ...(options.handshakeTimeoutMs !== undefined
        ? { handshakeTimeoutMs: options.handshakeTimeoutMs }
        : {}),
      now,
    });
    await node.start();
  } catch (error) {
    await closeStarted(
      () => node?.stop(),
      // Closes the DHT records source with it.
      () => started?.close(),
      () => internet.nostr?.close(),
      () => internet.turn?.close(),
    );
    throw error;
  }

  const refresh = async (): Promise<void> => {
    const current = readIdentityState(options.cryptoContext, directory);
    // The device's own certificate changed (recovery): a new endpoint is needed for its new keys.
    if (current === undefined || current.deviceCertificate.deviceId !== deviceId) return;
    if (descriptor.expiresAt - now() < DESCRIPTOR_RENEW_MS) descriptor = await describe();
    await node.refresh({
      identity: handshakeIdentity(current, keys),
      sessionDescriptor: descriptor,
    });
  };
  const timer = setInterval(() => {
    // The next interval retries; the lists in force stay valid until they expire.
    refresh().catch((error: unknown) => options.onError?.(error));
  }, REFRESH_INTERVAL_MS);
  timer.unref?.();
  return {
    node,
    refresh,
    close: () => {
      clearInterval(timer);
      node.stop();
      // Closes the DHT records source with it.
      void started?.close();
      internet.nostr?.close();
      void internet.turn?.close();
    },
  };
}
