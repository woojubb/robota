import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import { extractDtlsFingerprint, startPairingHandshake } from '@robota-sdk/agent-remote-pairing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MAX_PENDING_BYTES, SessionResumeBridge } from '../../index';
import { PairingGate } from '../pairing-gate.js';
import { WebRtcTransport } from '../webrtc-transport.js';
import { RtcPeer } from '../rtc-peer.js';
import { createInMemorySignalingPair, type ISignalingClient } from '../signaling.js';

import { admissionOutcome } from './admission-outcome.js';
import { inProcessDataChannel } from './in-process-datachannel.js';
import { CLOSE_GRACE_MS, pass } from './mesh-clock.js';

import type { TPairingFrame } from '@robota-sdk/agent-remote-pairing';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';
import type { IDataChannelModule, INdcConfig } from '../datachannel-loader.js';

/**
 * End-to-end PAIRED handshake over a REAL data channel. The host is a
 * `WebRtcTransport` with a `secret` (initiator ≡ offerer); the "remote device" here runs the RESPONDER
 * side of the same pairing handshake, then speaks the session protocol only after its own accept. Proves
 * the gate's routing switch works over a real channel: matching secrets → session exposed + round-trips;
 * mismatched secrets → both reject, session never exposed (fail closed).
 *
 * The peer that stops reading is the exception: that case runs over connections inside this process,
 * so that it sets the number of unwritten bytes itself.
 */

function createStubSession(): IInteractiveSession {
  return Object.assign(createTestInteractiveSession(), {
    getMessages: vi.fn().mockReturnValue([{ role: 'user', content: 'hi' }]),
    // Required. This double feeds `subscribeSessionEvents`, which calls it on every
    // turn-authored event — omitting it throws the moment a case emits one.
    getActiveDriverId: () => null,
    on: vi.fn(),
    off: vi.fn(),
  });
}

interface IRemoteResult {
  /** Resolves with the first session `TServerMessage` (only reachable if pairing accepted). */
  session: Promise<Record<string, unknown>>;
  /** Resolves true if the responder's pairing accepted, false if it rejected/closed. */
  paired: Promise<boolean>;
  /** Resolves when the remote's data channel closes. */
  closed: Promise<void>;
  /** Close the remote's data channel — the device going away. */
  close: () => void;
}

/**
 * The remote device (answerer + pairing RESPONDER). Extracts the host fingerprint from the offer and its
 * own from the answer, runs the responder handshake over the data channel, and — on accept — sends a
 * `get-messages` session frame. Session frames are only sent post-accept (phase separation).
 */
function connectRemotePaired(
  signaling: ISignalingClient,
  secret: string,
  loadDataChannel?: () => IDataChannelModule,
): IRemoteResult {
  let resolveSession!: (v: Record<string, unknown>) => void;
  let resolvePaired!: (v: boolean) => void;
  const session = new Promise<Record<string, unknown>>((res) => (resolveSession = res));
  const paired = new Promise<boolean>((res) => (resolvePaired = res));
  let resolveClosed!: () => void;
  const closed = new Promise<void>((res) => (resolveClosed = res));

  const peer = new RtcPeer(loadDataChannel ? { loadDataChannel } : {});
  peer.onLocalCandidate((c) =>
    signaling.send({ kind: 'ice', data: { candidate: c.candidate, sdpMid: c.mid } }),
  );

  let hostFingerprint: string | undefined;
  let localFingerprint: string | undefined;
  let chain: Promise<void> = Promise.resolve();
  signaling.onSignal((message) => {
    chain = chain.then(async () => {
      const data = message.data as { sdp?: string; candidate?: string; sdpMid?: string };
      if (message.kind === 'offer') {
        hostFingerprint = extractDtlsFingerprint(data.sdp!);
        const answer = await peer.acceptOffer(data.sdp!);
        localFingerprint = extractDtlsFingerprint(answer);
        signaling.send({ kind: 'answer', data: { type: 'answer', sdp: answer } });
      } else if (message.kind === 'ice') {
        peer.addRemoteCandidate({ candidate: data.candidate!, mid: data.sdpMid ?? '0' });
      }
    });
  });

  let remoteChannel: { close(): void } | undefined;
  peer.onDataChannel((channel) => {
    remoteChannel = channel;
    channel.onStateChange((state) => {
      if (state === 'closed') resolveClosed();
    });
    let accepted = false;
    const controller = startPairingHandshake(testIdentity, {
      secret,
      role: 'responder',
      localFingerprint: localFingerprint!,
      remoteFingerprint: hostFingerprint!,
      send: (frame: TPairingFrame) => {
        try {
          channel.send(JSON.stringify(frame));
        } catch {
          /* channel closing */
        }
      },
    });
    controller.result.then(
      () => {
        accepted = true;
        resolvePaired(true);
        channel.send(JSON.stringify({ type: 'get-messages' }));
      },
      () => resolvePaired(false),
    );
    channel.onMessage((text) => {
      if (!accepted) {
        // Pre-accept only pairing frames arrive; route them to the handshake.
        try {
          controller.onFrame(JSON.parse(text) as TPairingFrame);
        } catch {
          /* ignore */
        }
        return;
      }
      resolveSession(JSON.parse(text) as Record<string, unknown>);
    });
  });

  return { session, paired, closed, close: () => remoteChannel?.close() };
}

/** Connections inside this process whose channels hold as many unwritten bytes as the case says. */
function dataChannelHolding(bytes: () => number): IDataChannelModule {
  return {
    PeerConnection: function (name: string, config: INdcConfig) {
      const peer = new inProcessDataChannel.PeerConnection(name, config);
      return {
        ...peer,
        createDataChannel: (label: string) => ({
          ...peer.createDataChannel(label),
          bufferedAmount: bytes,
        }),
      };
    } as unknown as IDataChannelModule['PeerConnection'],
  };
}

/** Resolves once the host's gate has taken the history request a paired device sends. */
function historyRequestAtGate(): Promise<void> {
  const onInbound = PairingGate.prototype.onInbound;
  return new Promise<void>((resolve) => {
    vi.spyOn(PairingGate.prototype, 'onInbound').mockImplementation(function (
      this: PairingGate,
      data,
    ) {
      onInbound.call(this, data);
      if (data.includes('get-messages')) resolve();
    });
  });
}

// The handshake's own deadline never comes: only what the two peers say to each other ends a case.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('WebRtc pairing end-to-end', () => {
  it('matching secrets: both peers pair, the session is exposed, and get-messages round-trips', async () => {
    const secret = 'shared-secret-256bit-base64url-xyz';
    const [hostSig, remoteSig] = createInMemorySignalingPair();
    const transport = new WebRtcTransport({
      cryptoContext: testIdentity,
      signaling: hostSig,
      secret,
    });
    transport.attach(createStubSession());

    const remote = connectRemotePaired(remoteSig, secret);
    await transport.start();

    await expect(remote.paired).resolves.toBe(true);
    const reply = await remote.session;
    expect(reply.type).toBe('messages');
    await transport.stop();
  });

  it.each([
    ['of its own handler', false],
    ['of a resume bridge', true],
  ])('a paired peer that stops reading is disconnected on the path %s', async (_path, bridged) => {
    const secret = 'shared-secret-256bit-base64url-xyz';
    const [hostSig, remoteSig] = createInMemorySignalingPair();
    const session = createStubSession();
    const onDeliveryError = vi.fn();
    const onDropped = vi.fn();
    let unwritten = 0;
    const transport = new WebRtcTransport({
      cryptoContext: testIdentity,
      signaling: hostSig,
      secret,
      loadDataChannel: () => dataChannelHolding(() => unwritten),
      onDeliveryError,
      onDropped,
      ...(bridged ? { resumeBridge: new SessionResumeBridge({ session }) } : {}),
    });
    transport.attach(session);
    const remote = connectRemotePaired(remoteSig, secret, () => inProcessDataChannel);
    await transport.start();
    await remote.session;
    const say = vi.mocked(session.on).mock.calls.find(([event]) => event === 'text_delta')![1] as (
      delta: string,
    ) => void;

    unwritten = DEFAULT_MAX_PENDING_BYTES;
    say('at the limit');
    expect(onDeliveryError).not.toHaveBeenCalled();

    unwritten += 1;
    say('over it');
    expect(onDeliveryError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining('budget exceeded') }),
      'text_delta',
    );
    expect(onDropped).toHaveBeenCalledTimes(1);
    await pass(CLOSE_GRACE_MS);
    await remote.closed;
    await transport.stop();
  });

  it('mismatched secrets: both reject, the session is never exposed (fail closed)', async () => {
    const [hostSig, remoteSig] = createInMemorySignalingPair();
    const session = createStubSession();
    const { outcome, onAccept, onReject } = admissionOutcome();
    const transport = new WebRtcTransport({
      cryptoContext: testIdentity,
      signaling: hostSig,
      secret: 'host-secret',
      onPaired: onAccept,
      onPairingFailed: onReject,
    });
    transport.attach(session);

    const remote = connectRemotePaired(remoteSig, 'different-secret');
    await transport.start();

    await expect(remote.paired).resolves.toBe(false);
    await expect(outcome).resolves.toBe('refused');
    // The host never built the session bridge → getMessages was never invoked over the channel.
    expect(session.getMessages as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    await transport.stop();
  });

  it('a driving connection the host operator does not approve never reaches the session', async () => {
    const secret = 'shared-secret-256bit-base64url-xyz';
    const [hostSig, remoteSig] = createInMemorySignalingPair();
    const session = createStubSession();
    const { outcome, onAccept, onReject } = admissionOutcome();
    const requested = historyRequestAtGate();
    // Declined only once the device's request waits at the gate, so there is something to leak.
    const approve = vi.fn(async () => {
      await requested;
      return false;
    });
    const transport = new WebRtcTransport({
      cryptoContext: testIdentity,
      signaling: hostSig,
      secret,
      connectionApproval: { approve },
      onPaired: onAccept,
      onPairingFailed: onReject,
    });
    transport.attach(session);

    const remote = connectRemotePaired(remoteSig, secret);
    await transport.start();

    // The handshake itself succeeds — the device is who it says — and the operator still decides.
    await expect(remote.paired).resolves.toBe(true);
    await expect(outcome).resolves.toBe('refused');
    expect(approve).toHaveBeenCalledTimes(1);
    expect(session.getMessages as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(onAccept).not.toHaveBeenCalled();
    await transport.stop();
  });

  it('a device that goes away while the operator decides withdraws the question and is never admitted', async () => {
    const secret = 'shared-secret-256bit-base64url-xyz';
    const [hostSig, remoteSig] = createInMemorySignalingPair();
    const question = Promise.withResolvers<AbortSignal>();
    const answer = Promise.withResolvers<boolean>();
    const approve = (context: { signal: AbortSignal }): Promise<boolean> => {
      question.resolve(context.signal);
      return answer.promise;
    };
    const { outcome, onAccept, onReject } = admissionOutcome();
    const requested = historyRequestAtGate();
    const session = createStubSession();
    const transport = new WebRtcTransport({
      cryptoContext: testIdentity,
      signaling: hostSig,
      secret,
      connectionApproval: { approve },
      onPaired: onAccept,
      onPairingFailed: onReject,
    });
    transport.attach(session);

    const remote = connectRemotePaired(remoteSig, secret);
    await transport.start();
    await expect(remote.paired).resolves.toBe(true);
    const signal = await question.promise;
    await requested;

    remote.close();
    vi.runOnlyPendingTimers(); // a channel's close leaves after a grace period
    await expect(outcome).resolves.toBe('refused');
    expect(signal.aborted).toBe(true);
    expect(onReject).toHaveBeenCalledTimes(1);
    answer.resolve(true);
    // The gate takes the answer on the microtask queue, which is empty by the next turn.
    await new Promise((resolve) => setImmediate(resolve));
    expect(onAccept).not.toHaveBeenCalled();
    expect(session.getMessages as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    await transport.stop();
  });

  it('a driving connection the host operator approves reaches the session', async () => {
    const secret = 'shared-secret-256bit-base64url-xyz';
    const [hostSig, remoteSig] = createInMemorySignalingPair();
    const requested = historyRequestAtGate();
    // The device, already paired on its side, asks for the history while the operator decides, and
    // gets its answer once the operator says yes.
    const approve = vi.fn(async () => {
      await requested;
      return true;
    });
    const transport = new WebRtcTransport({
      cryptoContext: testIdentity,
      signaling: hostSig,
      secret,
      connectionApproval: { approve },
    });
    transport.attach(createStubSession());

    const remote = connectRemotePaired(remoteSig, secret);
    await transport.start();

    await expect(remote.paired).resolves.toBe(true);
    const reply = await remote.session;
    expect(reply.type).toBe('messages');
    expect(approve).toHaveBeenCalledTimes(1);
    await transport.stop();
  });
});
