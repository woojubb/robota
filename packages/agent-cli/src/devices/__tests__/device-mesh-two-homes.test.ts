/**
 * End to end, CLI side: two devices, each with its own `HOME` (its own `~/.agent-fixture/devices` and its
 * own credential store), connect through a relay, admit each other with the device handshake, and
 * deliver a message. The identity each endpoint uses is only what `/devices` left under its `HOME`.
 * The first case, and the one through a TURN relay, run over real WebRTC; the others are about what
 * crosses a connection, and connect inside this process.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  certifyDevice,
  generateDeviceKeyAgreementKeyPair,
  generateDeviceSignKeyPair,
  issueDeviceRevocationList,
  issueDeviceRoster,
} from '@robota-sdk/agent-remote-pairing';
import {
  createInMemoryItemNetwork,
  createInMemoryMdnsBus,
  createInMemoryMeshRelayHub,
  createInMemoryNostrHub,
} from '@robota-sdk/agent-transport/webrtc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFileCredentialStore } from '../../credentials/file-credential-store.js';
import { createTestRuntimeContext } from './runtime-context-fixture.js';
import { addressCachePath } from '../address-cache.js';
import { createDeviceIdentityService } from '../device-identity-service.js';
import { reissueDueLists } from '../device-list-reissue.js';
import {
  openDeviceMesh,
  saveAdoptedLists,
  type IDeviceMeshEndpoint,
  type IOpenDeviceMeshOptions,
  type TListsSaved,
} from '../device-mesh.js';
import {
  acceptDeviceChannels,
  acceptDeviceFiles,
  handoffToDevice,
  sendFileToDevice,
} from '../mesh-files.js';
import { createHandoffComposition } from '../../handoff/handoff-composition-root.js';
import { mintHandoffGrant } from '../../handoff/handoff-grant.js';
import { readHandoffIdentity } from '../../handoff/handoff-host-adapter.js';
import { createHandoffReceiver } from '../../handoff/handoff-receiving.js';
import { openHandoffWire } from '../../handoff/handoff-wire.js';
import { prepareOutgoingFile } from '../../peer-files/outgoing-file.js';
import { parseMeshInternetSettings } from '../mesh-internet-settings.js';
import {
  deviceIdentityCredentialKeys,
  loadDevicePrivateKeys,
  loadSigningKey,
  storeKeyPair,
} from '../identity-keys.js';
import {
  readIdentityState,
  writeIdentityState,
  type IDeviceIdentityState,
} from '../identity-state.js';
import { scriptedOperator } from './fake-secret-terminal.js';
import { inProcessDataChannels } from './in-process-data-channel.js';

import { createUserSessionStore } from '@robota-sdk/agent-framework/node';

import type { TReceiveHandoffOutcome } from '../../handoff/handoff-receive.js';
import type { ICredentialStore } from '@robota-sdk/agent-core';
import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';
import type { ICapabilityApprovalRequest } from '@robota-sdk/agent-interface/session-mobility';
import type { IDeviceMeshLink, IRendezvousItemStore } from '@robota-sdk/agent-transport/webrtc';
import type { ICliRuntimeContext } from '../../product/runtime-context.js';

const HOUR = 60 * 60 * 1000;

/**
 * What another device sends is kept only in a directory closed to other users, and that is read from
 * its mode bits. Windows has none, so nothing is received there.
 */
const itReceives = it.skipIf(process.platform === 'win32');

interface IHome {
  readonly home: string;
  readonly root: string;
  readonly directory: string;
  readonly store: ICredentialStore;
  readonly productRuntime: ICliRuntimeContext;
}

function makeHome(label: string): IHome {
  const home = mkdtempSync(join(tmpdir(), `agent-fixture-mesh-${label}-`));
  const root = join(home, '.agent-fixture');
  return {
    home,
    root,
    directory: join(root, 'devices'),
    store: createFileCredentialStore(join(root, 'credentials'), { withinRoot: root }),
    productRuntime: createTestRuntimeContext(root),
  };
}

function stateOf(home: IHome): IDeviceIdentityState {
  const state = readIdentityState(home.productRuntime.cryptoContext, home.directory);
  if (state === undefined) throw new Error('no identity');
  return state;
}

let laptop: IHome;
let desktop: IHome;
let clock: number;
let inProcess: Pick<IOpenDeviceMeshOptions, 'loadDataChannel'>;
const open: IDeviceMeshEndpoint[] = [];
const endpointErrors: unknown[] = [];

function service(home: IHome) {
  return createDeviceIdentityService({
    productRuntime: home.productRuntime,
    directory: home.directory,
    withinRoot: home.root,
    store: home.store,
    openTerminal: () => scriptedOperator().session,
    now: () => clock,
    defaultDeviceName: () => 'laptop',
  });
}

/**
 * The desktop enrols the way `/devices add|join` will: it generates its own keys, the laptop (the
 * signing-key holder) certifies them and issues a roster naming it, and the desktop keeps the result.
 */
async function enrolDesktop(): Promise<string> {
  const held = stateOf(laptop);
  const signingKey = await loadSigningKey(
    laptop.store,
    laptop.productRuntime.config.credentials.serviceNamespace,
    held.signingKeyCertificate,
  );
  if (signingKey === undefined) throw new Error('no signing key');
  const [sign, ka] = await Promise.all([
    generateDeviceSignKeyPair(true),
    generateDeviceKeyAgreementKeyPair(true),
  ]);
  const certificate = await certifyDevice(laptop.productRuntime.cryptoContext, {
    signingKey,
    signPublicKey: sign.publicKey,
    kaPublicKey: ka.publicKey,
    kaEpoch: 0,
    name: 'desktop',
    capabilities: ['message', 'presence'],
    issuedAt: clock,
  });
  const roster = await issueDeviceRoster(laptop.productRuntime.cryptoContext, {
    signingKey,
    seq: held.roster.seq + 1,
    issuedAt: clock,
    devices: [...held.roster.devices, certificate],
  });
  writeIdentityState(laptop.directory, { ...held, roster }, laptop.root);
  const keys = deviceIdentityCredentialKeys(
    desktop.productRuntime.config.credentials.serviceNamespace,
  );
  await storeKeyPair(desktop.store, keys.deviceSign, sign);
  await storeKeyPair(desktop.store, keys.deviceKeyAgreement, ka);
  writeIdentityState(
    desktop.directory,
    { ...held, roster, deviceCertificate: certificate, holdsSigningKey: false, marks: {} },
    desktop.root,
  );
  return certificate.deviceId;
}

beforeEach(async () => {
  clock = Date.now();
  inProcess = { loadDataChannel: inProcessDataChannels() };
  laptop = makeHome('laptop');
  desktop = makeHome('desktop');
  expect((await service(laptop).init({})).ok).toBe(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  endpointErrors.length = 0;
  for (const endpoint of open.splice(0)) endpoint.close();
  rmSync(laptop.home, { recursive: true, force: true });
  rmSync(desktop.home, { recursive: true, force: true });
});

/** `home`'s mesh endpoint, opened with `options`. */
async function endpoint(
  home: IHome,
  options: Omit<
    IOpenDeviceMeshOptions,
    'root' | 'cryptoContext' | 'credentialServiceNamespace' | 'store'
  >,
) {
  const opened = await openDeviceMesh({
    root: home.root,
    cryptoContext: home.productRuntime.cryptoContext,
    credentialServiceNamespace: home.productRuntime.config.credentials.serviceNamespace,
    store: home.store,
    now: () => clock,
    onError: (error) => endpointErrors.push(error),
    ...options,
  });
  open.push(opened);
  return opened;
}

/** An item network, and `stored(n)`: once it holds `n` records. */
function itemNetwork() {
  const network = createInMemoryItemNetwork();
  const waiting: { readonly count: number; readonly resolve: () => void }[] = [];
  return {
    items: network.items,
    store: (): IRendezvousItemStore => {
      const store = network.store();
      return {
        ...store,
        put: async (...item) => {
          await store.put(...item);
          for (const { count, resolve } of waiting) if (network.items().length >= count) resolve();
        },
      };
    },
    stored: (count: number) =>
      new Promise<void>((resolve) => {
        waiting.push({ count, resolve });
      }),
  };
}

describe('device mesh between two HOMEs', () => {
  it('connects, admits each other by the device handshake, and delivers a message', async () => {
    const desktopId = await enrolDesktop();
    const laptopId = stateOf(laptop).deviceCertificate.deviceId;
    const hub = createInMemoryMeshRelayHub();
    const atLaptop = (await endpoint(laptop, { relay: hub.connect() })).node;
    const atDesktop = (await endpoint(desktop, { relay: hub.connect() })).node;

    const [toDesktop, toLaptop] = await Promise.all([
      atLaptop.connect(desktopId),
      atDesktop.connect(laptopId),
    ]);

    expect(toDesktop.admission.deviceId).toBe(desktopId);
    expect(toLaptop.admission.deviceId).toBe(laptopId);
    // Capabilities are the certificate's intersected with the local policy.
    expect([...toDesktop.admission.capabilities].sort()).toEqual(['message', 'presence']);
    const received = new Promise<string>((resolve) => toLaptop.onMessage(resolve));
    toDesktop.send('from the laptop');
    await expect(received).resolves.toBe('from the laptop');
  });

  it('lists reissued while running are put in force, handed over to the peer, and saved there', async () => {
    const desktopId = await enrolDesktop();
    const hub = createInMemoryMeshRelayHub();
    const laptopEndpoint = await endpoint(laptop, { relay: hub.connect(), ...inProcess });
    // Hours later the laptop, which holds the signing key, reissues its lists on disk.
    clock += 20 * HOUR;
    await expect(
      reissueDueLists({
        productRuntime: laptop.productRuntime,
        directory: laptop.directory,
        withinRoot: laptop.root,
        store: laptop.store,
        now: () => clock,
      }),
    ).resolves.toBe('reissued');
    const newer = stateOf(laptop);
    expect(stateOf(desktop).revocation.seq).toBeLessThan(newer.revocation.seq);
    await laptopEndpoint.refresh();
    // Lists travel in a handshake, so the desktop comes online only now: opened earlier, the two
    // endpoints connect on their own at start and this handshake would already be over.
    let onListsSaved!: (outcome: TListsSaved) => void;
    const saved = new Promise<TListsSaved>((resolve) => (onListsSaved = resolve));
    await endpoint(desktop, { relay: hub.connect(), ...inProcess, onListsSaved });

    const outcome = await saved;
    expect(endpointErrors).toEqual([]);
    expect(outcome).toBe('saved');
    expect(stateOf(desktop).revocation.seq).toBe(newer.revocation.seq);
    expect(stateOf(desktop).roster.seq).toBe(newer.roster.seq);
  });

  it('after `/devices revoke`, the revoked device is refused', async () => {
    const desktopId = await enrolDesktop();
    expect((await service(laptop).revoke(desktopId.slice(0, 12))).ok).toBe(true);

    const hub = createInMemoryMeshRelayHub();
    const atLaptop = (await endpoint(laptop, { relay: hub.connect(), ...inProcess })).node;
    await expect(atLaptop.connect(desktopId)).rejects.toThrow(/not a rostered, unrevoked/);

    // The desktop, which knows of no revocation, announces itself where the laptop would be.
    const relay = hub.connect();
    const nobodyThere = new Promise((resolve) => relay.onAbsent(resolve));
    await endpoint(desktop, { relay, ...inProcess });
    await nobodyThere;
    expect(atLaptop.link(desktopId)).toBeUndefined();
  });

  it('beyond the local network, publishes records and signals over public relays (in-process fakes)', async () => {
    const desktopId = await enrolDesktop();
    const laptopId = stateOf(laptop).deviceCertificate.deviceId;
    const network = itemNetwork();
    const nostr = createInMemoryNostrHub();
    // Each home has its own relay and no mDNS: only the public ways can join them.
    const openFar = async (home: IHome) =>
      (
        await endpoint(home, {
          relay: createInMemoryMeshRelayHub().connect(),
          lan: { host: '127.0.0.1', mdns: false },
          internet: {
            settings: parseMeshInternetSettings(undefined),
            stores: [network.store()],
            nostrPool: nostr.pool(),
            maxPublishJitterMs: 0,
          },
          ...inProcess,
        })
      ).node;
    const published = network.stored(4);
    const [atLaptop, atDesktop] = [await openFar(laptop), await openFar(desktop)];

    const [toDesktop, toLaptop] = await Promise.all([
      atLaptop.connect(desktopId),
      atDesktop.connect(laptopId),
    ]);
    const received = new Promise<string>((resolve) => toLaptop.onMessage(resolve));
    toDesktop.send('across networks');
    await expect(received).resolves.toBe('across networks');
    // Each device published its records, and nothing public names either device.
    await published;
    const everything = JSON.stringify([
      nostr.events,
      network.items().map((i) => Buffer.from(i.v).toString('latin1')),
    ]);
    for (const id of [laptopId, desktopId]) expect(everything).not.toContain(id);
  });

  describe('where no direct path works', () => {
    const internet = (
      settings: Record<string, unknown>,
      network: ReturnType<typeof itemNetwork>,
    ) => ({
      lan: { host: '127.0.0.1', mdns: false as const },
      internet: {
        settings: parseMeshInternetSettings({ nostrRelays: [], ...settings }),
        stores: [network.store()],
        maxPublishJitterMs: 0,
      },
    });

    it('a relay-only device reaches its peer through the relay that peer runs, learned from its sealed records', async () => {
      const desktopId = await enrolDesktop();
      const laptopId = stateOf(laptop).deviceCertificate.deviceId;
      const network = itemNetwork();
      const hub = createInMemoryMeshRelayHub();
      // The laptop's first record is its sealed hints, relay included; the desktop looks after it.
      const hints = network.stored(1);
      const { node: atLaptop } = await endpoint(laptop, {
        relay: hub.connect(),
        ...internet({ relay: { serve: true, port: 0, host: '127.0.0.1' } }, network),
      });
      await hints;
      const { node: atDesktop } = await endpoint(desktop, {
        relay: hub.connect(),
        ...internet({ relayOnly: true }, network),
      });

      const [toDesktop, toLaptop] = await Promise.all([
        atLaptop.connect(desktopId),
        atDesktop.connect(laptopId),
      ]);

      expect(toLaptop.admission.deviceId).toBe(laptopId);
      const received = new Promise<string>((resolve) => toLaptop.onMessage(resolve));
      toDesktop.send('through the relay');
      await expect(received).resolves.toBe('through the relay');
    });

    it('a relay-only device with no relay to use is refused with the explicit error', async () => {
      await enrolDesktop();
      const laptopId = stateOf(laptop).deviceCertificate.deviceId;
      const network = itemNetwork();
      const hub = createInMemoryMeshRelayHub();
      await endpoint(laptop, { relay: hub.connect(), ...internet({}, network), ...inProcess });
      const { node: atDesktop } = await endpoint(desktop, {
        relay: hub.connect(),
        ...internet({ relayOnly: true }, network),
        ...inProcess,
      });

      await expect(atDesktop.connect(laptopId)).rejects.toThrow(/a relay device is needed/);
    });
  });

  describe('file transfer', () => {
    async function linked(approve: boolean | undefined) {
      const desktopId = await enrolDesktop();
      const laptopId = stateOf(laptop).deviceCertificate.deviceId;
      const hub = createInMemoryMeshRelayHub();
      const policy = ['file', 'message', 'presence'] as const;
      const asked: string[] = [];
      const atLaptop = (
        await endpoint(laptop, { relay: hub.connect(), localPolicy: policy, ...inProcess })
      ).node;
      const atDesktop = (
        await endpoint(desktop, {
          relay: hub.connect(),
          localPolicy: policy,
          ...inProcess,
          ...(approve !== undefined
            ? {
                operatorApprover: {
                  approve: async (request) => {
                    asked.push(request.summary ?? '');
                    return approve;
                  },
                },
              }
            : {}),
        })
      ).node;
      const [toDesktop, toLaptop] = await Promise.all([
        atLaptop.connect(desktopId),
        atDesktop.connect(laptopId),
      ]);
      acceptDeviceFiles(toLaptop, { root: desktop.root });
      const workspace = join(laptop.home, 'project');
      mkdirSync(workspace, { recursive: true });
      return { toDesktop, laptopId, asked, workspace };
    }

    async function prepared(workspace: string, name: string, content: Buffer) {
      writeFileSync(join(workspace, name), content);
      const result = await prepareOutgoingFile({
        path: name,
        cwd: workspace,
        home: laptop.home,
        origin: 'operator',
        maxBytes: 32 * 1024 * 1024,
      });
      if (!result.ok) throw new Error(result.reason);
      return result.file;
    }

    itReceives(
      'delivers a verified copy on a channel of its own, with the operator yes',
      async () => {
        const { toDesktop, laptopId, asked, workspace } = await linked(true);
        const content = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7) % 256));
        const messages: string[] = [];
        toDesktop.onMessage((body) => messages.push(body));

        await expect(
          sendFileToDevice(toDesktop, await prepared(workspace, 'data.bin', content)),
        ).resolves.toEqual({ state: 'delivered' });

        const kept = join(desktop.root, 'peer-files', laptopId, 'data.bin');
        expect(readFileSync(kept).equals(content)).toBe(true);
        expect(asked).toHaveLength(1);
        expect(asked[0]).toContain('data.bin');
        // Nothing of the transfer went over the message channel.
        expect(messages).toEqual([]);
      },
    );

    itReceives('refuses a file the receiving operator did not approve', async () => {
      const { toDesktop, laptopId, workspace } = await linked(false);
      const result = await sendFileToDevice(
        toDesktop,
        await prepared(workspace, 'data.bin', Buffer.from('nope')),
      );
      expect(result.state).toBe('refused');
      expect(readdirSync(join(desktop.root, 'peer-files', laptopId))).toEqual([]);
    });

    it('refuses every file when nobody can approve it', async () => {
      const { toDesktop, workspace } = await linked(undefined);
      const result = await sendFileToDevice(
        toDesktop,
        await prepared(workspace, 'data.bin', Buffer.from('nope')),
      );
      expect(result.state).toBe('refused');
    });
  });

  describe('hand-off', () => {
    const composition = createHandoffComposition();

    function session(): IInteractiveSessionRecord {
      return {
        id: 'session-laptop',
        cwd: '/work/project',
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T01:00:00.000Z',
        messages: [
          {
            id: 'm-0',
            timestamp: new Date('2026-09-01T00:00:00.000Z'),
            state: 'complete',
            role: 'user',
            content: 'from a peer',
            metadata: { driverId: 'peer:other', turnSource: 'peer' },
          },
        ],
      };
    }

    async function linked(approve: boolean) {
      const desktopId = await enrolDesktop();
      const laptopId = stateOf(laptop).deviceCertificate.deviceId;
      const hub = createInMemoryMeshRelayHub();
      const policy = ['handoff', 'message', 'presence'] as const;
      const asked: ICapabilityApprovalRequest[] = [];
      const atLaptop = (
        await endpoint(laptop, {
          relay: hub.connect(),
          localPolicy: policy,
          ...inProcess,
          operatorApprover: { approve: async () => true },
        })
      ).node;
      const atDesktop = (
        await endpoint(desktop, {
          relay: hub.connect(),
          localPolicy: policy,
          ...inProcess,
          operatorApprover: {
            approve: async (request) => {
              asked.push(request);
              return approve;
            },
          },
        })
      ).node;
      const [toDesktop, toLaptop] = await Promise.all([
        atLaptop.connect(desktopId),
        atDesktop.connect(laptopId),
      ]);
      // The desktop saves what it takes into a session store under its own HOME.
      const store = createUserSessionStore(join(desktop.home, '.agent-fixture', 'sessions'), {
        sealing: 'plain',
      });
      /** Once a receiver, on either side, is done with what it was pushed or asked. */
      let onOutcome!: (outcome: TReceiveHandoffOutcome) => void;
      const ended = new Promise<TReceiveHandoffOutcome>((resolve) => (onOutcome = resolve));
      const receiverAt = (
        home: IHome,
        deviceId: string,
        persist: (r: IInteractiveSessionRecord) => boolean,
      ) => ({
        deviceId,
        receive: createHandoffReceiver({
          productRuntime: home.productRuntime,
          root: home.root,
          composition,
          identity: () => readHandoffIdentity(home.root, home.productRuntime),
          resolveCredential: () => true,
          persist,
          deviceLabel: 'this device',
          now: () => clock,
        }),
        onOutcome,
      });
      acceptDeviceChannels(toLaptop, {
        handoff: receiverAt(desktop, desktopId, (kept) => {
          store.save(kept);
          return true;
        }),
      });
      // The laptop takes hand-offs too, so a pull reaches a receiver that could take one.
      acceptDeviceChannels(toDesktop, { handoff: receiverAt(laptop, laptopId, () => true) });
      const keys = await loadDevicePrivateKeys(
        laptop.store,
        laptop.productRuntime.config.credentials.serviceNamespace,
        stateOf(laptop).deviceCertificate,
      );
      if (keys === undefined) throw new Error('no laptop keys');
      const signer = { userId: stateOf(laptop).userId, signPrivateKey: keys.signPrivateKey };
      return { toDesktop, toLaptop, desktopId, laptopId, asked, store, ended, signer };
    }

    function pushTo(
      link: IDeviceMeshLink,
      from: string,
      to: string,
      signer: { userId: string; signPrivateKey: CryptoKey },
      onReadOnly: () => void,
    ) {
      return handoffToDevice(link, {
        cryptoContext: laptop.productRuntime.cryptoContext,
        composition,
        request: {
          handoffId: 'handoff-laptop-1',
          sessionId: 'session-laptop',
          sourceDeviceId: from,
          destinationDeviceId: to,
          record: session(),
          runtime: {},
          offeredAt: clock,
        },
        mintGrant: (manifest, fingerprint) =>
          mintHandoffGrant(
            laptop.productRuntime.cryptoContext,
            signer,
            manifest,
            fingerprint,
            clock,
          ),
        onReadOnly,
      });
    }

    itReceives(
      'pushes a session from one HOME to the other, saved there unstarted, with the operator yes',
      async () => {
        const { toDesktop, desktopId, laptopId, asked, store, ended, signer } = await linked(true);
        let readOnly = 0;
        const { outcome, source } = await pushTo(toDesktop, laptopId, desktopId, signer, () => {
          readOnly += 1;
        });

        expect(outcome.phase).toBe('committed');
        expect(source.isAuthoritative()).toBe(false);
        expect(readOnly).toBe(1);
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({
          capability: 'handoff',
          scope: 'request',
          deviceId: laptopId,
        });
        const loaded = store.load('session-laptop');
        expect(loaded.status).toBe('valid');
        if (loaded.status !== 'valid') return;
        // The peer attribution survived the seal, the carrier and the decoder.
        expect(loaded.record.messages[0]?.metadata).toEqual({
          driverId: 'peer:other',
          turnSource: 'peer',
        });
        // Nothing is left aside once it is saved.
        await expect(ended).resolves.toMatchObject({ received: true });
        expect(readdirSync(join(desktop.root, 'handoff', laptopId))).toEqual([]);
      },
    );

    it('refuses a session the receiving operator did not approve, and the source keeps it', async () => {
      const { toDesktop, desktopId, laptopId, store, signer } = await linked(false);
      const { outcome, source } = await pushTo(toDesktop, laptopId, desktopId, signer, () => {
        throw new Error('the source must not let go');
      });
      expect(outcome.phase).toBe('abandoned');
      expect(source.isAuthoritative()).toBe(true);
      expect(store.load('session-laptop').status).toBe('missing');
    });

    it('refuses a pull: the desktop cannot ask the laptop for its session', async () => {
      const { toLaptop, ended } = await linked(true);
      const wire = openHandoffWire(await toLaptop.openFileChannel());
      wire.send({ t: 'handoff-pull' });
      await expect(wire.next(60_000)).resolves.toMatchObject({
        t: 'handoff-refuse',
        reason: 'push-only',
      });
      wire.close();
      await expect(ended).resolves.toMatchObject({ received: false, reason: 'push-only' });
    });
  });

  it('with no relay, finds the peer on the local network and remembers where, owner-only', async () => {
    const desktopId = await enrolDesktop();
    const laptopId = stateOf(laptop).deviceCertificate.deviceId;
    const bus = createInMemoryMdnsBus();
    const lan = {
      host: '127.0.0.1',
      mdns: { createTransport: () => bus.transport('127.0.0.1'), addresses: () => ['127.0.0.1'] },
    };
    // Looking for a peer is bounded in time. Here that time passes only as this process gets to run,
    // so a machine that stalls cannot end a lookup whose answer is already on its way.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
    const atLaptop = (await endpoint(laptop, { lan, ...inProcess })).node;
    const atDesktop = (await endpoint(desktop, { lan, ...inProcess })).node;

    const [toDesktop, toLaptop] = await Promise.all([
      atLaptop.connect(desktopId),
      atDesktop.connect(laptopId),
    ]);
    const received = new Promise<string>((resolve) => toLaptop.onMessage(resolve));
    toDesktop.send('across the room');
    await expect(received).resolves.toBe('across the room');

    const path = addressCachePath(laptop.directory);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    const stored = readFileSync(path, 'utf8');
    expect(stored).toContain(desktopId);
    expect(stored).toContain('127.0.0.1');
    expect(stored).not.toContain(stateOf(laptop).deviceCertificate.kaKey);
  });

  it('refuses to open without an identity, naming the command to run', async () => {
    await expect(endpoint(desktop, {})).rejects.toThrow(/\/devices init/);
  });
});

describe('saving lists a peer handed over', () => {
  async function laptopSigningKey() {
    const key = await loadSigningKey(
      laptop.store,
      laptop.productRuntime.config.credentials.serviceNamespace,
      stateOf(laptop).signingKeyCertificate,
    );
    if (key === undefined) throw new Error('no signing key');
    return key;
  }

  it('ignores a list that is not newer', async () => {
    const before = stateOf(laptop);
    const older = await issueDeviceRevocationList(laptop.productRuntime.cryptoContext, {
      signingKey: await laptopSigningKey(),
      seq: before.revocation.seq - 1,
      issuedAt: clock,
      revokedDeviceIds: [],
    });
    await expect(
      saveAdoptedLists(
        laptop.productRuntime.cryptoContext,
        laptop.directory,
        laptop.root,
        { revocation: older, marks: {} },
        clock,
      ),
    ).resolves.toBe(false);
    expect(stateOf(laptop).revocation.sig).toBe(before.revocation.sig);
  });

  it('ignores a list from another signing key', async () => {
    const before = stateOf(laptop);
    const foreign = {
      ...before.revocation,
      seq: before.revocation.seq + 1,
      signingKeyId: 'x'.repeat(43),
    };
    await expect(
      saveAdoptedLists(
        laptop.productRuntime.cryptoContext,
        laptop.directory,
        laptop.root,
        { revocation: foreign, marks: {} },
        clock,
      ),
    ).resolves.toBe(false);
    expect(stateOf(laptop).revocation.sig).toBe(before.revocation.sig);
  });

  it('refuses, and saves nothing, when the list does not verify for this device', async () => {
    const before = stateOf(laptop);
    const revokingSelf = await issueDeviceRevocationList(laptop.productRuntime.cryptoContext, {
      signingKey: await laptopSigningKey(),
      seq: before.revocation.seq + 1,
      issuedAt: clock,
      revokedDeviceIds: [before.deviceCertificate.deviceId],
    });
    await expect(
      saveAdoptedLists(
        laptop.productRuntime.cryptoContext,
        laptop.directory,
        laptop.root,
        { revocation: revokingSelf, marks: {} },
        clock,
      ),
    ).rejects.toThrow(/did not verify/);
    expect(stateOf(laptop).revocation.sig).toBe(before.revocation.sig);
  });
});
