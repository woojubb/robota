/**
 * Constructing the pairing-gated WebRTC transport the remote-control controller registers.
 *
 * "How a transport is built from resolved inputs" is a different subject from "what state the
 * remote-control session is in", which is the controller's. It is a file of its own because this is
 * the one place a new transport option is threaded, so it is worth being findable.
 */

import { WebRtcTransport } from '@robota-sdk/agent-transport/webrtc';

import type {
  IConnectionApproval,
  IIceServer,
  IHostReconnectConfig,
  ILocalPeerProof,
  ISignalingClient,
} from '@robota-sdk/agent-transport/webrtc';
import type { IPairingResult } from '@robota-sdk/agent-remote-pairing';
import type { IConfigurableTransport } from '@robota-sdk/agent-interface/transport';
import { HISTORY_PAGE_MAX_BYTES, SessionResumeBridge } from '@robota-sdk/agent-transport';
import type { IProtocolSession, ISessionMessageHandlerOptions } from '@robota-sdk/agent-transport';
import type { IIdentityContext } from '@robota-sdk/agent-remote-pairing';

export type TUsageReporters = Pick<
  ISessionMessageHandlerOptions,
  'personalUsageReporter' | 'usageReporter' | 'storedSessionUsageReporter'
>;

export function defaultCreateResumeBridge(
  session: IProtocolSession,
  usageReporters?: TUsageReporters,
): SessionResumeBridge {
  return new SessionResumeBridge({
    session,
    surface: 'remote',
    // This is the reconnectable WebRTC path, so it can never prove locality.
    commandSurfaceLocality: 'remote',
    // The bridge buffers a frame before it is sent, over a data channel that carries a fraction of
    // the inbound limit: an app view or tool result over a history page is refused, not buffered.
    maxFrameBytes: HISTORY_PAGE_MAX_BYTES,
    ...usageReporters,
  });
}

export interface ITransportHooks {
  readonly onPaired: (result?: IPairingResult) => void;
  readonly onPairingFailed: () => void;
  readonly onDropped?: () => void;
  /** Why the host itself ends a connection: something for the peer could not be sent. */
  readonly onDeliveryError?: (error: Error) => void;
  /** The operator's say over each connection. Required: no connection drives by default. */
  readonly connectionApproval: IConnectionApproval;
}

export interface IIceOptions {
  readonly iceServers?: readonly IIceServer[];
  readonly forceTurn?: boolean;
}

/**
 * Build the transport.
 *
 * Optional inputs are spread conditionally rather than passed as `undefined`: the transport's
 * options are `exactOptionalPropertyTypes`-strict, and "absent" is a different statement from
 * "present and undefined" for every one of them — `localPeer` most of all, where absent means the
 * gate demands no local peer (a REMOTE peer has no guarded rendezvous to have reached, so demanding
 * one unconditionally would refuse every legitimate remote session).
 */
export function defaultCreateTransport(
  cryptoContext: IIdentityContext,
  signaling: ISignalingClient,
  secret: string,
  hooks: ITransportHooks,
  ice: IIceOptions,
  reconnect?: IHostReconnectConfig,
  resumeBridge?: SessionResumeBridge,
  localPeer?: ILocalPeerProof,
  usageReporters?: TUsageReporters,
): IConfigurableTransport<IProtocolSession> {
  return new WebRtcTransport({
    cryptoContext,
    signaling,
    secret,
    onPaired: hooks.onPaired,
    onPairingFailed: hooks.onPairingFailed,
    connectionApproval: hooks.connectionApproval,
    ...(hooks.onDropped ? { onDropped: hooks.onDropped } : {}),
    ...(hooks.onDeliveryError ? { onDeliveryError: hooks.onDeliveryError } : {}),
    ...(ice.iceServers ? { iceServers: ice.iceServers } : {}),
    ...(ice.forceTurn ? { forceTurn: ice.forceTurn } : {}),
    ...(reconnect ? { reconnect } : {}),
    ...(resumeBridge ? { resumeBridge } : {}),
    ...(localPeer ? { localPeer } : {}),
    ...(usageReporters?.personalUsageReporter
      ? { personalUsageReporter: usageReporters.personalUsageReporter }
      : {}),
    ...(usageReporters?.usageReporter ? { usageReporter: usageReporters.usageReporter } : {}),
    ...(usageReporters?.storedSessionUsageReporter
      ? { storedSessionUsageReporter: usageReporters.storedSessionUsageReporter }
      : {}),
  });
}
