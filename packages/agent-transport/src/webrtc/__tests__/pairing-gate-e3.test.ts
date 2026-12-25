import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import {
  deriveIdentityId,
  exportPublicKey,
  generateIdentityKeyPair,
  importPublicKey,
  startDeviceReconnect,
  type TReconnectFrame,
} from '@robota-sdk/agent-remote-pairing';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PairingGate, type IHostReconnectConfig } from '../pairing-gate.js';

import { admissionOutcome } from './admission-outcome.js';

/**
 * The host gate's device-identity admission paths, in isolation with a stub channel: first-pair
 * ENROLLMENT (pin the device key, expose the session) and mutual RECONNECT (admit a pinned device, deny an
 * unknown/revoked one) — all fail-closed.
 */

function stubSession(): IInteractiveSession {
  return Object.assign(createTestInteractiveSession(), {
    getMessages: vi.fn().mockReturnValue([]),
    // Required. This double feeds `subscribeSessionEvents`, which calls it on every
    // turn-authored event — omitting it throws the moment a case emits one.
    getActiveDriverId: () => null,
    on: vi.fn(),
    off: vi.fn(),
  });
}

/** A channel that can route parsed frames to a sink (the counterpart controller). */
function stubChannel(sink?: (frame: unknown) => void): {
  channel: { send: (d: string) => void; close: () => void };
  closed: () => boolean;
} {
  let closed = false;
  return {
    channel: {
      send(d: string): void {
        sink?.(JSON.parse(d));
      },
      close(): void {
        closed = true;
      },
    },
    closed: () => closed,
  };
}

const FP = { localFingerprint: 'HOST:FP', remoteFingerprint: 'DEV:FP' };

async function hostConfig(over: Partial<IHostReconnectConfig> = {}): Promise<{
  cfg: IHostReconnectConfig;
  hostKeyPair: CryptoKeyPair;
}> {
  const hostKeyPair = await generateIdentityKeyPair(true);
  const hostPublicSpki = await exportPublicKey(hostKeyPair.publicKey);
  return {
    hostKeyPair,
    cfg: {
      hostIdentityId: await deriveIdentityId(hostPublicSpki),
      hostPublicSpki,
      hostPrivateKey: hostKeyPair.privateKey,
      resolveDevicePublicKey: async () => undefined,
      onEnroll: vi.fn(),
      ...over,
    },
  };
}

// The handshake's own deadline never comes: only what the two sides say to each other ends a case.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PairingGate first-pair enrollment', () => {
  it('after the pairing handshake accepts, advertises the host key, pins the device key, and exposes the session', async () => {
    const { cfg } = await hostConfig();
    const { outcome, onAccept, onReject } = admissionOutcome();
    // Fake handshake that accepts immediately (isolates the enrollment path from real pairing
    // crypto).
    const fakeHandshake = (() => ({
      result: Promise.resolve({ sessionKey: 'k' }),
      onFrame: () => {},
    })) as never;

    const hostKeyAdvertised = Promise.withResolvers<void>();
    const { channel } = stubChannel((frame) => {
      if ((frame as { t?: string }).t === 'enroll-key') hostKeyAdvertised.resolve();
    });
    const gate = new PairingGate({
      cryptoContext: testIdentity,
      channel,
      session: stubSession(),
      secret: 's',
      role: 'initiator',
      ...FP,
      reconnect: cfg,
      onAccept,
      onReject,
      startHandshake: fakeHandshake,
    });

    // Client opens first-pair mode.
    gate.onInbound(JSON.stringify({ t: 'pair-nonce', nonce: 'n' }));
    await hostKeyAdvertised.promise;

    // Device replies with its public key → host pins it and exposes the session.
    const deviceKey = await generateIdentityKeyPair(false);
    const deviceSpki = await exportPublicKey(deviceKey.publicKey);
    gate.onInbound(JSON.stringify({ t: 'enroll-key', spki: deviceSpki }));
    await expect(outcome).resolves.toBe('accepted');
    expect(cfg.onEnroll).toHaveBeenCalledWith(await deriveIdentityId(deviceSpki), deviceSpki);
  });
});

describe('PairingGate reconnect', () => {
  async function pinnedDevice(): Promise<{
    keyPair: CryptoKeyPair;
    deviceId: string;
    publicKey: CryptoKey;
  }> {
    const keyPair = await generateIdentityKeyPair(false);
    const spki = await exportPublicKey(keyPair.publicKey);
    return {
      keyPair,
      deviceId: await deriveIdentityId(spki),
      publicKey: await importPublicKey(spki),
    };
  }

  it('admits a pinned device via mutual reconnect and exposes the session (no re-enroll)', async () => {
    const device = await pinnedDevice();
    const { cfg } = await hostConfig({
      resolveDevicePublicKey: async (id) => (id === device.deviceId ? device.publicKey : undefined),
    });
    const hostPublicKey = await importPublicKey(cfg.hostPublicSpki);
    const { outcome, onAccept, onReject } = admissionOutcome();

    let gate!: PairingGate;
    let deviceCtrl!: ReturnType<typeof startDeviceReconnect>;
    // Route host→device frames into the device controller.
    const { channel } = stubChannel((frame) => deviceCtrl.onFrame(frame as TReconnectFrame));
    gate = new PairingGate({
      cryptoContext: testIdentity,
      channel,
      session: stubSession(),
      secret: 's',
      role: 'initiator',
      ...FP,
      reconnect: cfg,
      onAccept,
      onReject,
    });
    // Device drives the reconnect; its frames go into the gate.
    deviceCtrl = startDeviceReconnect(testIdentity, {
      deviceId: device.deviceId,
      hostIdentityId: cfg.hostIdentityId,
      localFingerprint: FP.remoteFingerprint,
      remoteFingerprint: FP.localFingerprint,
      devicePrivateKey: device.keyPair.privateKey,
      pinnedHostPublicKey: hostPublicKey,
      send: (frame) => gate.onInbound(JSON.stringify(frame)),
    });

    await deviceCtrl.result;
    await expect(outcome).resolves.toBe('accepted');
    expect(onReject).not.toHaveBeenCalled();
    expect(cfg.onEnroll).not.toHaveBeenCalled();
  });

  it('fail-closed: an unknown/revoked device is denied (channel closed, no session)', async () => {
    const { cfg } = await hostConfig({ resolveDevicePublicKey: async () => undefined });
    const { outcome, onAccept, onReject } = admissionOutcome();
    const { channel, closed } = stubChannel();
    const gate = new PairingGate({
      cryptoContext: testIdentity,
      channel,
      session: stubSession(),
      secret: 's',
      role: 'initiator',
      ...FP,
      reconnect: cfg,
      onAccept,
      onReject,
    });
    gate.onInbound(JSON.stringify({ t: 'rc-hello', deviceId: 'ghost', nonceDevice: 'ZGV2' }));
    await expect(outcome).resolves.toBe('refused');
    expect(onAccept).not.toHaveBeenCalled();
    expect(closed()).toBe(true);
  });
});
