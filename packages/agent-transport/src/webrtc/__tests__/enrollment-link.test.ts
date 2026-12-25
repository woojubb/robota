import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadDataChannel } from '../datachannel-loader.js';
import {
  EnrollmentLinkError,
  dialEnrollment,
  listenForEnrollment,
  type IEnrollmentChannel,
} from '../enrollment-link.js';
import { createInMemoryMeshRelayHub } from '../mesh-relay.js';

const EXISTING = 'e'.repeat(43);
const JOINER = 'j'.repeat(43);

function nextFrame(channel: IEnrollmentChannel): Promise<unknown> {
  return new Promise((resolve) => {
    const stop = channel.onFrame((frame) => {
      stop();
      resolve(frame);
    });
  });
}

// An attempt's deadline comes only when a case brings it on.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.runOnlyPendingTimers(); // connections close after a grace period
  vi.useRealTimers();
});

describe('enrollment link — a data channel bound to the negotiated connection', () => {
  it('connects dialer and listener through the relay; each names the other by its verified certificate', async () => {
    const hub = createInMemoryMeshRelayHub();
    const listenerRelay = hub.connect();
    const dialerRelay = hub.connect();
    const accepted = Promise.withResolvers<IEnrollmentChannel>();
    const listener = listenForEnrollment({
      relay: listenerRelay,
      inbound: EXISTING,
      outbound: JOINER,
      onChannel: accepted.resolve,
    });
    try {
      const [dialed, existing] = await Promise.all([
        dialEnrollment({ relay: dialerRelay, inbound: JOINER, outbound: EXISTING }),
        accepted.promise,
      ]);
      expect(dialed.remoteFingerprint).toBe(existing.localFingerprint);
      expect(existing.remoteFingerprint).toBe(dialed.localFingerprint);
      expect(dialed.localFingerprint).not.toBe(existing.localFingerprint);

      const arrived = nextFrame(existing);
      dialed.send({ t: 'hello' });
      expect(await arrived).toEqual({ t: 'hello' });
      const closed = new Promise<void>((resolve) => existing.onClose(resolve));
      dialed.close();
      vi.runOnlyPendingTimers(); // the close leaves after a grace period
      await closed;
    } finally {
      listener.close();
      listenerRelay.close();
      dialerRelay.close();
    }
  });

  it('refuses at once when nobody waits at the topic', async () => {
    const hub = createInMemoryMeshRelayHub();
    const relay = hub.connect();
    try {
      const error = await dialEnrollment({ relay, inbound: JOINER, outbound: EXISTING }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(EnrollmentLinkError);
      expect((error as EnrollmentLinkError).reason).toBe('absent');
    } finally {
      relay.close();
    }
  });

  it('serves one attempt at a time: a second dialer is not taken while the first channel is open', async () => {
    const hub = createInMemoryMeshRelayHub();
    const listenerRelay = hub.connect();
    const first = hub.connect();
    const second = hub.connect();
    const accepted = Promise.withResolvers<IEnrollmentChannel>();
    // A taken offer gets a connection at once, so their number tells without waiting for an answer.
    const connect = vi.fn(loadDataChannel);
    const listener = listenForEnrollment({
      relay: listenerRelay,
      inbound: EXISTING,
      outbound: JOINER,
      loadDataChannel: connect,
      onChannel: accepted.resolve,
    });
    try {
      const [one] = await Promise.all([
        dialEnrollment({ relay: first, inbound: JOINER, outbound: EXISTING }),
        accepted.promise,
      ]);
      const offered = new Promise<void>((resolve) => {
        listenerRelay.onMessage((_topic, data) => {
          if ((data as { kind?: string }).kind === 'offer') resolve();
        });
      });
      const other = dialEnrollment({ relay: second, inbound: JOINER, outbound: EXISTING }).catch(
        (e: unknown) => e,
      );
      await offered;
      await vi.runOnlyPendingTimersAsync();
      expect(((await other) as EnrollmentLinkError).reason).toBe('timeout');
      expect(connect).toHaveBeenCalledTimes(1);
      one.close();
    } finally {
      listener.close();
      for (const relay of [listenerRelay, first, second]) relay.close();
    }
  });
});
