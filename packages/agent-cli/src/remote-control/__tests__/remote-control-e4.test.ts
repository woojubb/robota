import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import {
  createIdentityContext,
  deriveReconnectRendezvous,
  deriveReconnectSeed,
  generatePairingSecret,
} from '@robota-sdk/agent-remote-pairing';
import type { IConfigurableTransport } from '@robota-sdk/agent-interface/transport';
import type { IProtocolSession } from '@robota-sdk/agent-transport';
import type { ISignalingClient } from '@robota-sdk/agent-transport/webrtc';
import { TransportRegistry } from '@robota-sdk/agent-framework';
import { createFileTransportSettingsRepository } from '@robota-sdk/agent-framework/node';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ITransportHooks } from '../default-transport-factory.js';
import type { IHostIdentity } from '../host-identity.js';
import { RemoteControlController } from '../remote-control-controller.js';
import { createRemoteControlTransportHost } from '../transport-host-adapter.js';
import { createTestRuntimeContext } from '../../devices/__tests__/runtime-context-fixture.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import type { ITrustedDeviceRecord, ITrustedDeviceStore } from '../trusted-device-store.js';

/**
 * The REAL registry, not `{ register: () => {} }`.
 *
 * A no-op `register` would remove the one rule the reconnect path has to keep — `register` refuses
 * a duplicate `transport.name`, and every `WebRtcTransport` is named `webrtc` — so these tests
 * would pass even if every reconnect registration threw.
 *
 * Constructed with a temp settings path: the registry only reads it for saved transport config, and
 * an absent file means "no saved config", which is what these tests want.
 */
const cryptoContext = createIdentityContext('test-agent-domain');

function realRegistry(): TransportRegistry {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'agent-fixture-rc-registry-')));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return new TransportRegistry(
    createFileTransportSettingsRepository(join(directory, 'settings.json')),
  );
}

/**
 * The host's controller reconnect orchestration with fakes (no real WebRTC): first-pair
 * persists the reconnect seed+counter; a drop re-arms the `{counter, counter+1}` rooms at the rotating
 * rendezvous; a confirmed reconnect advances the counter (resync-on-success); the ceiling frees the session.
 */

interface ICreatedTransport {
  hooks: ITransportHooks;
  reconnect: unknown;
  bridge: unknown;
  rendezvous: string | undefined;
  transport: IConfigurableTransport<IProtocolSession>;
}

/** A store that also says when a device's reconnect seed lands: the derivation is detached. */
function memoryStore(): ITrustedDeviceStore & { seeded(deviceId: string): Promise<void> } {
  const map = new Map<string, ITrustedDeviceRecord>();
  const waiting = new Map<string, () => void>();
  return {
    list: () => [...map.values()],
    get: (id) => map.get(id),
    upsert: (r) => {
      map.set(r.deviceId, r);
      if (r.reconnectSeed) waiting.get(r.deviceId)?.();
    },
    revoke: (id) => map.delete(id),
    seeded: (deviceId) =>
      new Promise((resolve) => {
        if (map.get(deviceId)?.reconnectSeed) resolve();
        else waiting.set(deviceId, resolve);
      }),
  };
}

function fakeTransport(): IConfigurableTransport<IProtocolSession> {
  return {
    name: 'webrtc',
    // `TransportRegistry.register` refuses a transport whose lifecycle shape disagrees
    // with its `waitForCompletion` presence. This omitted `lifecycle` and nothing noticed, because
    // `register` was stubbed to a no-op — the cast below hid it from the compiler and the no-op hid
    // it from the runtime.
    lifecycle: { kind: 'service' as const },
    defaultEnabled: false,
    attach: vi.fn(),
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    validateOptions: () => true,
  } as unknown as IConfigurableTransport<IProtocolSession>;
}

async function hostIdentity(): Promise<IHostIdentity> {
  // A minimal identity — the reconnect orchestration only reads hostIdentityId/publicKeySpki here.
  return {
    keyPair: {} as CryptoKeyPair,
    publicKeySpki: 'host-spki',
    hostIdentityId: 'host-id',
  };
}

function setup(
  store: ITrustedDeviceStore,
  identity: IHostIdentity,
  failFirstStart = false,
  deriveRendezvous?: (seed: string, counter: number) => Promise<string>,
) {
  const created: ICreatedTransport[] = [];
  const rendezvouses: string[] = [];
  const ceilings: { cb: () => void; delayMs: number }[] = [];
  const session = Object.assign(createTestInteractiveSession(), {
    on: vi.fn(),
    off: vi.fn(),
    getMessages: () => [],
  });
  const registry = realRegistry();
  // Both settle from the controller's detached work: the second reconnect room, a failed start.
  let openRooms: () => void = () => undefined;
  const roomsOpened = new Promise<void>((resolve) => (openRooms = resolve));
  let reportStartFailure: () => void = () => undefined;
  const startFailed = new Promise<void>((resolve) => (reportStartFailure = resolve));
  const reported: string[] = [];
  const productRuntime = createTestRuntimeContext('/tmp/remote-control-e4-test');
  const controller = new RemoteControlController({
    productRuntime,
    host: createRemoteControlTransportHost(registry, productRuntime),
    readRelayUrl: () => 'ws://relay',
    readClientUrl: () => 'https://client/',
    getSession: () => session,
    renderQr: () => Promise.resolve('[QR]'),
    trustedDeviceStore: store,
    loadHostIdentity: () => Promise.resolve(identity),
    reportError: (message) => {
      reported.push(message);
      reportStartFailure();
    },
    createResumeBridge: () =>
      ({
        dispose: vi.fn(),
        attach: vi.fn(),
        detach: vi.fn(),
        onClientMessage: vi.fn(),
        setDriverId: vi.fn(), // onEnroll binds the paired device id as the co-drive driver id
      }) as never,
    createSignaling: (_url, rendezvous) => {
      rendezvouses.push(rendezvous);
      return {
        send: vi.fn(),
        onSignal: vi.fn(() => () => {}),
        close: vi.fn(),
      } as unknown as ISignalingClient;
    },
    ...(deriveRendezvous ? { deriveReconnectRendezvous: deriveRendezvous } : {}),
    schedule: (cb, delayMs) => {
      ceilings.push({ cb, delayMs });
      return () => {
        const i = ceilings.findIndex((c) => c.cb === cb);
        if (i >= 0) ceilings.splice(i, 1);
      };
    },
    createTransport: (_context, _s, _secret, hooks, _ice, reconnect, bridge) => {
      const transport = fakeTransport();
      if (failFirstStart && created.length === 0) {
        vi.mocked(transport.start).mockRejectedValueOnce(new Error('start failed'));
      }
      created.push({
        hooks,
        reconnect,
        bridge,
        rendezvous: rendezvouses[rendezvouses.length - 1],
        transport,
      });
      // The first pairing and then the two rooms of a drop.
      if (created.length === 3) openRooms();
      return transport;
    },
  });
  return {
    controller,
    created,
    rendezvouses,
    ceilings,
    session,
    registry,
    productRuntime,
    roomsOpened,
    startFailed,
    reported,
  };
}

describe('RemoteControlController reconnect', () => {
  it.each(['stop', 'pairing-failure', 'start-failure'] as const)(
    're-admits a fresh transport after %s without a duplicate registry entry',
    async (reason) => {
      const { controller, created, registry, startFailed } = setup(
        memoryStore(),
        await hostIdentity(),
        reason === 'start-failure',
      );
      await controller.enable();
      if (reason === 'stop') await controller.stop();
      else if (reason === 'pairing-failure') created[0].hooks.onPairingFailed();
      else await startFailed;

      await controller.enable();
      expect(created).toHaveLength(2);
      expect(created[1].transport.attach).toHaveBeenCalled();
      expect(created[1].transport.start).toHaveBeenCalled();
      const entries = registry.getAll().filter((entry) => entry.transport.name === 'webrtc');
      expect(entries).toHaveLength(1);
      await registry.stopAll();
      expect(created[1].transport.stop).toHaveBeenCalledOnce();
    },
  );

  it('first pair persists the reconnect seed+counter; a drop re-arms the counter/counter+1 rooms', async () => {
    const store = memoryStore();
    const { controller, created, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();

    // First-pair: enroll the device, then accept with a sessionKey → seed persisted.
    const reconnectCfg = created[0].reconnect as { onEnroll: (id: string, spki: string) => void };
    reconnectCfg.onEnroll('dev-1', 'dev-spki');
    const sessionKey = generatePairingSecret().secret;
    created[0].hooks.onPaired({ sessionKey });
    await store.seeded('dev-1');

    const seed = await deriveReconnectSeed(cryptoContext, sessionKey);
    const record = store.get('dev-1');
    expect(record?.reconnectSeed).toBe(seed);
    expect(record?.reconnectCounter).toBe(0);
    expect(created[0].bridge).toBeDefined(); // the resume bridge was passed to the transport

    // Drop the paired channel → the controller registers the two reconnect rooms (async HKDF derivations).
    created[0].hooks.onDropped?.();
    await roomsOpened;
    const reconnectRooms = created.slice(1).map((c) => c.rendezvous);
    expect(reconnectRooms).toContain(await deriveReconnectRendezvous(cryptoContext, seed, 0));
    expect(reconnectRooms).toContain(await deriveReconnectRendezvous(cryptoContext, seed, 1));
  });

  it('opens no reconnect room once secure mode is on, though the device paired before it', async () => {
    const store = memoryStore();
    const { controller, created, productRuntime, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'dev-spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');

    overrideProductSecureMode(productRuntime, true);
    created[0].hooks.onDropped?.();
    await roomsOpened;
    // Past a start deferred behind any await: microtasks all run before this turn.
    await new Promise<void>((resolve) => setImmediate(resolve));

    for (const room of created.slice(1)) expect(room.transport.start).not.toHaveBeenCalled();
  });

  it('a confirmed reconnect advances the counter (resync-on-success) and promotes the winner', async () => {
    const store = memoryStore();
    const { controller, created, ceilings, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    const sessionKey = generatePairingSecret().secret;
    created[0].hooks.onPaired({ sessionKey });
    await store.seeded('dev-1');

    created[0].hooks.onDropped?.();
    await roomsOpened;
    const seed = (store.get('dev-1') as ITrustedDeviceRecord).reconnectSeed as string;
    // The device came back in the counter+1 room (it had advanced; host had not).
    const room1 = await deriveReconnectRendezvous(cryptoContext, seed, 1);
    const winner = created.slice(1).find((c) => c.rendezvous === room1)!;
    expect(ceilings).toHaveLength(1); // ceiling armed
    winner.hooks.onPaired(); // reconnect confirmed at counter 1

    expect(store.get('dev-1')?.reconnectCounter).toBe(2); // resync-on-success: used(1) + 1
    expect(ceilings).toHaveLength(0); // ceiling cancelled on reconnect
    expect(controller.getStatus()).toEqual({ state: 'paired' });
  });

  it('a trusted device returning to a reconnect room still needs the operator', async () => {
    const store = memoryStore();
    const { controller, created, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');
    created[0].hooks.onDropped?.();
    await roomsOpened;

    for (const room of created.slice(1)) {
      // No operator approver is configured in this setup, so nobody can say yes.
      await expect(
        room.hooks.connectionApproval.approve({
          deviceId: 'dev-1',
          viaReconnect: true,
          signal: new AbortController().signal,
        }),
      ).resolves.toBe(false);
    }
  });

  it('a drop leaves exactly one webrtc entry — candidates are not registered', async () => {
    const store = memoryStore();
    const { controller, created, registry, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');

    created[0].hooks.onDropped?.();
    await roomsOpened;

    // A drop opens TWO reconnect rooms while the original entry is still present. Registering each
    // candidate threw `Duplicate transport name: webrtc` out of a callback nothing observed, so the
    // suite stayed green on its assertions while six rejections went unhandled. The count is the
    // observable that distinguishes "not registered" from "registered and the throw was swallowed".
    expect(registry.getAll().filter((e) => e.transport.name === 'webrtc')).toHaveLength(1);
    expect(created.length).toBeGreaterThan(1); // rooms really were opened

    // The entry count alone does not distinguish "never registered" from "register threw", because a
    // throw leaves the count at one too. What separates them is whether the candidates became
    // USABLE: `register` ran before `attach`/`start`, so a throw there left every candidate created
    // and never attached — the reconnect rooms existed and no device could be served by them.
    for (const candidate of created.slice(1)) {
      expect(candidate.transport.attach).toHaveBeenCalled();
      expect(candidate.transport.start).toHaveBeenCalled();
    }
  });

  it('promotion swaps the registry entry to the winner, not the abandoned peer', async () => {
    const store = memoryStore();
    const { controller, created, registry, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');

    const original = created[0].transport;
    created[0].hooks.onDropped?.();
    await roomsOpened;
    const seed = (store.get('dev-1') as ITrustedDeviceRecord).reconnectSeed as string;
    const room1 = await deriveReconnectRendezvous(cryptoContext, seed, 1);
    const winner = created.slice(1).find((c) => c.rendezvous === room1)!;
    winner.hooks.onPaired();

    // Without the swap the entry keeps naming a peer the controller abandoned, so `stopAll` at
    // shutdown stops that one and never reaches the peer actually serving the session.
    const entry = registry.getAll().find((e) => e.transport.name === 'webrtc');
    expect(entry?.transport.binding).toBe('bound');
    expect(entry?.transport).not.toBe(original);
    const originalStops = vi.mocked(original.stop).mock.calls.length;
    const winnerStops = vi.mocked(winner.transport.stop).mock.calls.length;
    await registry.stopAll();
    expect(winner.transport.stop).toHaveBeenCalledTimes(winnerStops + 1);
    expect(original.stop).toHaveBeenCalledTimes(originalStops);
    expect(controller.getStatus()).toEqual({ state: 'paired' });
  });

  it('says why the paired device was dropped, and still opens the reconnect rooms', async () => {
    const store = memoryStore();
    const { controller, created, roomsOpened, reported } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');

    // The order of the transport: the reason first, then the drop.
    created[0].hooks.onDeliveryError?.(new Error('budget spent'));
    created[0].hooks.onDropped?.();
    await roomsOpened;

    expect(reported).toEqual(['Remote control dropped the connected device: budget spent']);
    expect(controller.getStatus()).toEqual({ state: 'paired' });
  });

  it('says why a device that came back was dropped, and nothing for a peer without the device', async () => {
    const store = memoryStore();
    const { controller, created, roomsOpened, reported } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');
    created[0].hooks.onDropped?.();
    await roomsOpened;
    const [original, winner, loser] = created;

    winner.hooks.onDeliveryError?.(new Error('a room no device has reached'));
    winner.hooks.onPaired();
    original.hooks.onDeliveryError?.(new Error('the abandoned first peer'));
    loser.hooks.onDeliveryError?.(new Error('the losing room'));
    expect(reported).toEqual([]);

    winner.hooks.onDeliveryError?.(new Error('budget spent'));
    expect(reported).toEqual(['Remote control dropped the connected device: budget spent']);
  });

  it('the reconnect-window ceiling frees the session when no device returns', async () => {
    const store = memoryStore();
    const { controller, created, ceilings, roomsOpened } = setup(store, await hostIdentity());
    await controller.enable();
    (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
      'dev-1',
      'spki',
    );
    created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
    await store.seeded('dev-1');
    created[0].hooks.onDropped?.();
    await roomsOpened;
    expect(created).toHaveLength(3);

    expect(ceilings).toHaveLength(1);
    ceilings[0].cb(); // fire the ceiling — no device returned
    expect(controller.getStatus()).toEqual({ state: 'off' });
    expect(
      (created[0].bridge as { dispose: ReturnType<typeof vi.fn> }).dispose,
    ).toHaveBeenCalledOnce();
    for (const candidate of created.slice(1)) {
      expect(candidate.transport.stop).toHaveBeenCalledOnce();
    }
  });

  it.each(['ceiling', 'stop', 'revoke'] as const)(
    'does not start late reconnect rooms after immediate %s during rendezvous derivation',
    async (reason) => {
      const store = memoryStore();
      let releaseDerivation: () => void = () => undefined;
      const derivationHeld = new Promise<void>((resolve) => {
        releaseDerivation = resolve;
      });
      const derivations: Promise<string>[] = [];
      const { controller, created, ceilings } = setup(
        store,
        await hostIdentity(),
        false,
        (_seed, counter) => {
          const derivation = derivationHeld.then(() => `room-${counter}`);
          derivations.push(derivation);
          return derivation;
        },
      );
      await controller.enable();
      (created[0].reconnect as { onEnroll: (id: string, spki: string) => void }).onEnroll(
        'dev-1',
        'spki',
      );
      created[0].hooks.onPaired({ sessionKey: generatePairingSecret().secret });
      await store.seeded('dev-1');
      created[0].hooks.onDropped?.();
      expect(ceilings).toHaveLength(1);
      expect(derivations).toHaveLength(2);
      if (reason === 'ceiling') ceilings[0].cb();
      else if (reason === 'revoke') expect(controller.revokeDevice('dev-1')).toBe(true);
      else expect(await controller.stop()).toBe('Remote control stopped.');
      releaseDerivation();
      await Promise.all(derivations);
      await Promise.resolve();
      expect(controller.getStatus()).toEqual({ state: 'off' });
      expect(created).toHaveLength(1);
      expect(
        (created[0].bridge as { dispose: ReturnType<typeof vi.fn> }).dispose,
      ).toHaveBeenCalledOnce();
    },
  );
});
