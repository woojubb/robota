import {
  certifyDevice,
  createIdentityContext,
  certifySigningKey,
  deriveMasterKey,
  generateDeviceKeyAgreementKeyPair,
  generateDeviceSignKeyPair,
  generateSigningKeyPair,
  issueDeviceRevocationList,
  issueDeviceRoster,
  issueSigningKeyRevocation,
  signSessionDescriptor,
  type IDeviceHandshakeIdentity,
  type ISessionDescriptor,
  type ISigningKey,
} from '@robota-sdk/agent-remote-pairing';
import {
  DeviceMeshNode,
  WsMeshRelayClient,
  loadDataChannel,
  type IDataChannelModule,
} from '@robota-sdk/agent-transport/webrtc';
import { createRequire } from 'node:module';

import { afterEach, describe, expect, it } from 'vitest';

import { startSignalingServer, type ISignalingServerHandle } from '../server.js';

/**
 * Two of one user's devices find each other through the real relay's `presence` / `message`
 * frames, connect over WebRTC, admit each other with the device handshake, and exchange a message.
 * The relay sees only opaque inbox topics and signaling blobs.
 */

const testIdentityContext = createIdentityContext('remote-signaling-test');

/** A product timeout no run reaches: an attempt that never ends is left to the runner's hang bound. */
const NEVER_MS = 2 ** 31 - 1;

/** WebRTC over loopback alone, whatever networks this machine is on. */
function loopbackDataChannel(): IDataChannelModule {
  const { PeerConnection } = loadDataChannel();
  return {
    PeerConnection: class extends PeerConnection {
      public constructor(...[name, config]: ConstructorParameters<typeof PeerConnection>) {
        const bound = { ...config, bindAddress: '127.0.0.1' };
        super(name, bound);
      }
    },
  };
}

const PHRASE =
  'hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length';

async function twoDevices(): Promise<[IDeviceHandshakeIdentity, ISessionDescriptor][]> {
  const now = Date.now();
  const master = await deriveMasterKey(PHRASE, { derivationPath: [100, 0] });
  const pair = await generateSigningKeyPair({ extractable: false });
  const certificate = await certifySigningKey(testIdentityContext, {
    masterPrivateKey: master.keyPair.privateKey,
    userId: master.userId,
    signingPublicKey: pair.publicKey,
    issuedAt: now,
  });
  const signingKey: ISigningKey = { certificate, privateKey: pair.privateKey };
  const devices = await Promise.all(
    ['laptop', 'desktop'].map(async (name) => {
      const sign = await generateDeviceSignKeyPair(false);
      const ka = await generateDeviceKeyAgreementKeyPair(false);
      const cert = await certifyDevice(testIdentityContext, {
        signingKey,
        signPublicKey: sign.publicKey,
        kaPublicKey: ka.publicKey,
        kaEpoch: 0,
        name,
        capabilities: ['message', 'presence'],
        issuedAt: now,
      });
      const session = await signSessionDescriptor(testIdentityContext, {
        signPrivateKey: sign.privateKey,
        deviceId: cert.deviceId,
        sessionId: `c2Vzc2lvbi${name}`,
        startedAt: now,
      });
      return { cert, sign, ka, session };
    }),
  );
  const roster = await issueDeviceRoster(testIdentityContext, {
    signingKey,
    seq: 1,
    issuedAt: now,
    devices: devices.map((d) => d.cert),
  });
  const revocation = await issueDeviceRevocationList(testIdentityContext, {
    signingKey,
    seq: 1,
    issuedAt: now,
    revokedDeviceIds: [],
  });
  const signingKeyRevocation = await issueSigningKeyRevocation(testIdentityContext, {
    masterPrivateKey: master.keyPair.privateKey,
    userId: master.userId,
    seq: 1,
    issuedAt: now,
    revokedSigningKeyIds: [],
  });
  return devices.map((d) => [
    {
      masterPublicKey: master.publicKey,
      signingKeyCertificate: certificate,
      deviceCertificate: d.cert,
      signPrivateKey: d.sign.privateKey,
      kaPrivateKey: d.ka.privateKey,
      roster,
      revocation,
      signingKeyRevocation,
      marks: {},
    },
    d.session,
  ]);
}

// The WebRTC library's own warnings, so a connection that fails in CI says why at its layer too.
(
  createRequire(import.meta.url)('node-datachannel') as {
    initLogger(level: string, callback: (level: string, message: string) => void): void;
  }
).initLogger('Warning', (level, message) => {
  process.stderr.write(`[libdatachannel ${level}] ${message}\n`);
});

let server: ISignalingServerHandle | undefined;
const cleanup: (() => void)[] = [];

afterEach(async () => {
  for (const step of cleanup.splice(0)) step();
  await server?.close();
  server = undefined;
});

describe('device mesh over the real signaling relay', () => {
  it('two devices connect, are admitted by the device handshake, and deliver a message', async () => {
    // Each ICE candidate is one relay message; how many there are is not this case's subject.
    server = await startSignalingServer({
      relay: { messageRate: { burst: Number.MAX_SAFE_INTEGER, refillPerMs: 0 } },
    });
    const url = `ws://127.0.0.1:${server.port}`;
    const [[laptop, laptopSession], [desktop, desktopSession]] = await twoDevices();
    const errors: Error[] = [];
    const node = (
      identity: IDeviceHandshakeIdentity,
      session: ISessionDescriptor,
    ): DeviceMeshNode => {
      const relay = new WsMeshRelayClient({ url, onError: (error) => errors.push(error) });
      const created = new DeviceMeshNode({
        identity,
        cryptoContext: testIdentityContext,
        sessionDescriptor: session,
        localPolicy: ['message'],
        relay,
        loadDataChannel: loopbackDataChannel,
        connectTimeoutMs: NEVER_MS,
        handshakeTimeoutMs: NEVER_MS,
      });
      cleanup.push(() => {
        created.stop();
        relay.close();
      });
      return created;
    };
    const a = node(laptop!, laptopSession!);
    const b = node(desktop!, desktopSession!);
    await a.start();
    await b.start();

    const [atA, atB] = await Promise.all([
      a.connect(desktop!.deviceCertificate.deviceId, NEVER_MS),
      b.connect(laptop!.deviceCertificate.deviceId, NEVER_MS),
    ]);
    const received = new Promise<string>((resolve) => atB.onMessage(resolve));
    atA.send('over the relay-established channel');

    await expect(received).resolves.toBe('over the relay-established channel');
    expect(atA.admission.capabilities).toEqual(['message']);
    expect(server.relay.presenceTopicCount).toBe(2);
    // Nothing the relay refused along the way (the first announcement may find the peer absent).
    expect(errors).toEqual([]);
  });
});
