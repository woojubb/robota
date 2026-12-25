import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';
const testIdentity = createIdentityContext('test-product');
/**
 * A WebRTC transport with no pairing secret must not expose the session by omission.
 *
 * `secret` is optional, and a data channel without one is wired straight to the session, where a
 * remote peer reaches tool execution. Running without pairing is legitimate for loopback and for
 * tests; what is not legitimate is that it happens because a field was left unset. So the transport
 * refuses to construct unless one of the two was chosen, and the refusal names both ways out.
 */

import { describe, expect, it } from 'vitest';

import { WebRtcTransport } from '../webrtc-transport.js';
import type { ISignalingClient } from '../signaling.js';

/** A signalling channel that is never used — these cases never get past the constructor. */
const signaling = {
  send: () => {},
  onMessage: () => () => {},
  close: () => {},
} as unknown as ISignalingClient;

describe('the WebRTC transport requires an admission decision', () => {
  it('refuses to construct with neither a secret nor an explicit open', () => {
    expect(() => new WebRtcTransport({cryptoContext: testIdentity,  signaling })).toThrow(/openReason|secret/);
  });

  it('constructs with a pairing secret', () => {
    expect(() => new WebRtcTransport({cryptoContext: testIdentity,  signaling, secret: 'pairing-secret' })).not.toThrow();
  });

  it('constructs open when the host says so, in writing', () => {
    expect(
      () =>
        new WebRtcTransport({cryptoContext: testIdentity,
          signaling,
          open: true,
          openReason: 'loopback only — no remote peer',
        }),
    ).not.toThrow();
  });

  it('refuses an open transport with no reason', () => {
    // `open: true` alone would be exactly the silent exposure the case above forbids, one keyword
    // further along.
    expect(() => new WebRtcTransport({cryptoContext: testIdentity,  signaling, open: true })).toThrow(/openReason/);
  });

  it('refuses a secret AND an explicit open together', () => {
    // Silently ignoring one of two contradictory options is how a caller ends up believing the
    // channel is gated when it is, or is not, by whichever option happened to win. The constructor
    // cannot know which they meant, so it does not choose.
    expect(
      () =>
        new WebRtcTransport({cryptoContext: testIdentity,  signaling, secret: 'pairing-secret', open: true, openReason: 'x' }),
    ).toThrow(/contradictory/);
  });
});
