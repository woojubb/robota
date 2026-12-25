/** @jest-environment node */
import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
import {
  deriveIdentityId,
  exportPublicKey,
  generateIdentityKeyPair,
  importPublicKey,
  startHostReconnect,
  type TReconnectFrame,
} from '@robota-sdk/agent-remote-pairing';

import { ResponderGate, type IDeviceIdentityConfig } from '../rtc-responder-gate';

/**
 * The browser ResponderGate device-identity paths: first-pair ENROLLMENT (pin the host key,
 * advertise the
 * device key, expose) and client-initiated RECONNECT (verify the host against the pinned key, fail-closed on
 * a rogue host).
 */

const FP = { localFingerprint: 'DEV:FP', remoteFingerprint: 'HOST:FP' };

function stubChannel(sink?: (f: unknown) => void): {
  channel: { send: (d: string) => void; close: () => void };
  sent: unknown[];
  closed: () => boolean;
} {
  const sent: unknown[] = [];
  let closed = false;
  return {
    channel: {
      send(d: string): void {
        const p = JSON.parse(d);
        sent.push(p);
        sink?.(p);
      },
      close(): void {
        closed = true;
      },
    },
    sent,
    closed: () => closed,
  };
}

async function deviceIdentity(
  over: Partial<IDeviceIdentityConfig> = {},
): Promise<IDeviceIdentityConfig> {
  const deviceKeyPair = await generateIdentityKeyPair(false);
  const devicePublicSpki = await exportPublicKey(deviceKeyPair.publicKey);
  return {
    deviceKeyPair,
    deviceId: await deriveIdentityId(devicePublicSpki),
    devicePublicSpki,
    onEnrollHost: jest.fn(),
    ...over,
  };
}

describe('ResponderGate first-pair enrollment', () => {
  it('after the pairing handshake accepts, pins the host key, advertises the device key, and exposes the session', async () => {
    const identity = await deviceIdentity();
    const accepted = Promise.withResolvers<void>();
    const paired = Promise.resolve({ sessionKey: 'k' });
    const fakeHandshake = (() => ({ result: paired, onFrame: () => {} })) as never;
    const { channel, sent } = stubChannel();

    const gate = new ResponderGate({cryptoContext: testIdentity,
      channel,
      secret: 's',
      ...FP,
      onMessage: jest.fn(),
      onAccept: accepted.resolve,
      deviceIdentity: identity,
      startHandshake: fakeHandshake,
    });

    // Drive the pairing handshake to accept (the gate waits on the same resolved result) then the host
    // advertises its key.
    gate.onInbound(JSON.stringify({ t: 'pair-nonce', nonce: 'n' }));
    await paired;
    const hostKey = await generateIdentityKeyPair(true);
    const hostSpki = await exportPublicKey(hostKey.publicKey);
    gate.onInbound(JSON.stringify({ t: 'enroll-key', spki: hostSpki }));

    await accepted.promise;
    expect(identity.onEnrollHost).toHaveBeenCalledWith(hostSpki, expect.anything()); // (hostSpki, sessionKey)
    expect(sent.some((f) => (f as { t?: string }).t === 'enroll-key')).toBe(true);
  });
});

const EVERY_TIMER_BUT_TIMEOUTS = [
  'Date',
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
] as const;

describe('ResponderGate reconnect', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('verifies the host and exposes the session against a matching host reconnect controller', async () => {
    const hostKey = await generateIdentityKeyPair(true);
    const hostSpki = await exportPublicKey(hostKey.publicKey);
    const hostIdentityId = await deriveIdentityId(hostSpki);
    const identity = await deviceIdentity({
      reconnect: { hostIdentityId, pinnedHostPublicKey: await importPublicKey(hostSpki) },
    });
    const devicePub = await importPublicKey(identity.devicePublicSpki);

    // The device (gate) initiates reconnect in its constructor, so the host controller must exist FIRST.
    let gate!: ResponderGate;
    const hostCtrl = startHostReconnect(testIdentity, {
      hostIdentityId,
      localFingerprint: FP.remoteFingerprint,
      remoteFingerprint: FP.localFingerprint,
      hostPrivateKey: hostKey.privateKey,
      resolveDevicePublicKey: async (id) => (id === identity.deviceId ? devicePub : undefined),
      send: (frame) => gate.onInbound(JSON.stringify(frame)),
    });
    const { channel } = stubChannel((frame) => hostCtrl.onFrame(frame as TReconnectFrame));
    const accepted = Promise.withResolvers<void>();
    gate = new ResponderGate({cryptoContext: testIdentity,
      channel,
      secret: 's',
      ...FP,
      onMessage: jest.fn(),
      onAccept: accepted.resolve,
      deviceIdentity: identity,
    });

    await hostCtrl.result;
    await accepted.promise;
  });

  it('fail-closed: a rogue host (wrong pinned key) → the device rejects and closes', async () => {
    const realHost = await generateIdentityKeyPair(true);
    const rogue = await generateIdentityKeyPair(true);
    const hostSpki = await exportPublicKey(realHost.publicKey);
    const hostIdentityId = await deriveIdentityId(hostSpki);
    // Device pinned the ROGUE key, but the real host signs — device verify fails.
    const identity = await deviceIdentity({
      reconnect: {
        hostIdentityId,
        pinnedHostPublicKey: await importPublicKey(await exportPublicKey(rogue.publicKey)),
      },
    });
    const devicePub = await importPublicKey(identity.devicePublicSpki);

    let gate!: ResponderGate;
    // Only the timeouts are held: the handshake's own steps are promises.
    jest.useFakeTimers({ doNotFake: [...EVERY_TIMER_BUT_TIMEOUTS] });
    const hostCtrl = startHostReconnect(testIdentity, {
      hostIdentityId,
      localFingerprint: FP.remoteFingerprint,
      remoteFingerprint: FP.localFingerprint,
      hostPrivateKey: realHost.privateKey,
      resolveDevicePublicKey: async () => devicePub,
      send: (frame) => gate.onInbound(JSON.stringify(frame)),
      timeoutMs: 1000,
    });
    const hostRejection = expect(hostCtrl.result).rejects.toThrow('reconnect handshake timed out');
    const { channel, closed } = stubChannel((frame) => hostCtrl.onFrame(frame as TReconnectFrame));
    const rejected = Promise.withResolvers<void>();
    gate = new ResponderGate({cryptoContext: testIdentity,
      channel,
      secret: 's',
      ...FP,
      onMessage: jest.fn(),
      onReject: rejected.resolve,
      deviceIdentity: identity,
    });

    await rejected.promise;
    expect(closed()).toBe(true);
    // The host never hears back and gives up on its own deadline.
    jest.advanceTimersByTime(1000);
    await hostRejection;
  });
});
