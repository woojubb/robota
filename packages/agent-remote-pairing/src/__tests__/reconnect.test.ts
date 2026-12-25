import { createIdentityContext } from '../identity/crypto-context.js';
const testIdentity = createIdentityContext('test-product');
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  deriveIdentityId,
  exportPublicKey,
  generateIdentityKeyPair,
  importPublicKey,
} from '../device-identity.js';
import { startDeviceReconnect, startHostReconnect, type TReconnectFrame } from '../reconnect.js';

/**
 * The MUTUAL reconnect controller: both sides authenticate before accept. Wires a
 * device controller and a host controller in-memory and asserts mutual accept + fail-closed on a rogue host,
 * an unknown device, and a tampered device proof.
 */

interface IHarness {
  hostKeyPair: CryptoKeyPair;
  deviceKeyPair: CryptoKeyPair;
  hostIdentityId: string;
  deviceId: string;
  pinnedHostPublicKey: CryptoKey;
  devicePublicKey: CryptoKey;
}

async function setup(): Promise<IHarness> {
  const hostKeyPair = await generateIdentityKeyPair(false);
  const deviceKeyPair = await generateIdentityKeyPair(false);
  const hostSpki = await exportPublicKey(hostKeyPair.publicKey);
  const deviceSpki = await exportPublicKey(deviceKeyPair.publicKey);
  return {
    hostKeyPair,
    deviceKeyPair,
    hostIdentityId: await deriveIdentityId(hostSpki),
    deviceId: await deriveIdentityId(deviceSpki),
    pinnedHostPublicKey: await importPublicKey(hostSpki),
    devicePublicKey: await importPublicKey(deviceSpki),
  };
}

/** Fingerprints as each side observes them (local/remote swapped) — sortedPair collapses them to one binding. */
const HOST_FP = { localFingerprint: 'HOST:FP', remoteFingerprint: 'DEVICE:FP' };
const DEVICE_FP = { localFingerprint: 'DEVICE:FP', remoteFingerprint: 'HOST:FP' };

// The deadline passes only when a case moves the clock, so real crypto never races it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

function connect(
  h: IHarness,
  opts: {
    resolveDevice?: (id: string) => Promise<CryptoKey | undefined>;
    pinnedHostPublicKey?: CryptoKey;
  } = {},
): {
  host: ReturnType<typeof startHostReconnect>;
  device: ReturnType<typeof startDeviceReconnect>;
} {
  let host!: ReturnType<typeof startHostReconnect>;
  let device!: ReturnType<typeof startDeviceReconnect>;
  const toHost = (f: TReconnectFrame): void => host.onFrame(f);
  const toDevice = (f: TReconnectFrame): void => device.onFrame(f);

  host = startHostReconnect(testIdentity, {
    hostIdentityId: h.hostIdentityId,
    ...HOST_FP,
    hostPrivateKey: h.hostKeyPair.privateKey,
    resolveDevicePublicKey:
      opts.resolveDevice ?? (async (id) => (id === h.deviceId ? h.devicePublicKey : undefined)),
    send: toDevice,
  });
  device = startDeviceReconnect(testIdentity, {
    deviceId: h.deviceId,
    hostIdentityId: h.hostIdentityId,
    ...DEVICE_FP,
    devicePrivateKey: h.deviceKeyPair.privateKey,
    pinnedHostPublicKey: opts.pinnedHostPublicKey ?? h.pinnedHostPublicKey,
    send: toHost,
  });
  return { host, device };
}

describe('mutual reconnect', () => {
  it('both sides accept when the device is pinned and the host key matches', async () => {
    const h = await setup();
    const { host, device } = connect(h);
    const [hr, dr] = await Promise.all([host.result, device.result]);
    expect(hr.deviceId).toBe(h.deviceId);
    expect(dr.deviceId).toBe(h.deviceId);
  });

  it('fail-closed: a rogue host (device pinned a different host key) → device rejects', async () => {
    const h = await setup();
    const wrongHost = await generateIdentityKeyPair(false);
    const wrongPinned = await importPublicKey(await exportPublicKey(wrongHost.publicKey));
    const { device } = connect(h, { pinnedHostPublicKey: wrongPinned });
    await expect(device.result).rejects.toThrow(/host authentication failed|rogue host/i);
  });

  it('fail-closed: an unknown/revoked device (resolver returns undefined) → host rejects', async () => {
    const h = await setup();
    const { host } = connect(h, { resolveDevice: async () => undefined });
    await expect(host.result).rejects.toThrow(/unknown or revoked/i);
  });

  it('fail-closed: a tampered device proof → host rejects', async () => {
    const h = await setup();
    // Host resolves a DIFFERENT device public key than the one actually signing → device proof fails verify.
    const other = await generateIdentityKeyPair(false);
    const otherPub = await importPublicKey(await exportPublicKey(other.publicKey));
    const { host } = connect(h, { resolveDevice: async () => otherPub });
    await expect(host.result).rejects.toThrow(/device authentication failed/i);
  });

  it('fail-closed: a captured rc-device proof replayed against a fresh challenge is rejected', async () => {
    const h = await setup();
    // Capture what the device says in a completed handshake.
    const captured: TReconnectFrame[] = [];
    let host1!: ReturnType<typeof startHostReconnect>;
    let device1!: ReturnType<typeof startDeviceReconnect>;
    host1 = startHostReconnect(testIdentity, {
      hostIdentityId: h.hostIdentityId,
      ...HOST_FP,
      hostPrivateKey: h.hostKeyPair.privateKey,
      resolveDevicePublicKey: async () => h.devicePublicKey,
      send: (f) => device1.onFrame(f),
    });
    device1 = startDeviceReconnect(testIdentity, {
      deviceId: h.deviceId,
      hostIdentityId: h.hostIdentityId,
      ...DEVICE_FP,
      devicePrivateKey: h.deviceKeyPair.privateKey,
      pinnedHostPublicKey: h.pinnedHostPublicKey,
      send: (f) => {
        captured.push(f);
        host1.onFrame(f);
      },
    });
    await Promise.all([host1.result, device1.result]);
    const [hello, staleProof] = captured;
    expect([hello?.t, staleProof?.t]).toEqual(['rc-hello', 'rc-device']);

    // Replayed word for word, the proof still fails: the fresh host handshake issued a new nonce.
    const host2 = startHostReconnect(testIdentity, {
      hostIdentityId: h.hostIdentityId,
      ...HOST_FP,
      hostPrivateKey: h.hostKeyPair.privateKey,
      resolveDevicePublicKey: async () => h.devicePublicKey,
      send: () => host2.onFrame(staleProof), // the challenge is pending once rc-host goes out
    });
    host2.onFrame(hello);
    await expect(host2.result).rejects.toThrow(/device authentication failed/);
  });

  it('fail-closed: times out if the counterpart never answers', async () => {
    const h = await setup();
    const device = startDeviceReconnect(testIdentity, {
      deviceId: h.deviceId,
      hostIdentityId: h.hostIdentityId,
      ...DEVICE_FP,
      devicePrivateKey: h.deviceKeyPair.privateKey,
      pinnedHostPublicKey: h.pinnedHostPublicKey,
      send: () => {}, // black hole — no host
      timeoutMs: 50,
    });
    vi.advanceTimersByTime(50);
    await expect(device.result).rejects.toThrow(/timed out/i);
  });
});
