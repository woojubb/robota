/**
 * ITransportAdapter implementation for WebSocket transport.
 *
 * Wraps createSessionMessageHandler into the unified ITransportAdapter interface.
 * After start(), the consumer must wire onMessage to their WebSocket.
 */

import { createOutboundDelivery, createSessionMessageHandler } from '../index';

import type { TUsageSurface } from '@robota-sdk/agent-interface/analytics';
import type { TDriverId } from '@robota-sdk/agent-interface/session';
import type {
  ITransportAdapter,
  ITransportLifecycleError,
} from '@robota-sdk/agent-interface/transport';
import type {
  IProtocolSession,
  ISessionMessageHandlerOptions,
  TServerMessage,
  TSessionSurfaceRole,
} from '../index';

export interface IWsTransportOptions {
  /** Send a JSON message to the connected WebSocket client. */
  send: (message: TServerMessage) => void;
  /**
   * Bytes the socket has accepted and not yet written: its `bufferedAmount`, read at every send.
   * Required, because only the caller can see it, and without it a peer that stops reading would
   * make the socket hold frames without bound.
   */
  pendingBytes: () => number;
  /**
   * Called once when `send` throws or the peer has stopped reading. Nothing more is sent after it;
   * closing the socket is the caller's part.
   */
  onDeliveryError?: (error: Error, event: string) => void;
  personalUsageReporter?: ISessionMessageHandlerOptions['personalUsageReporter'];
  usageReporter?: ISessionMessageHandlerOptions['usageReporter'];
  storedSessionUsageReporter?: ISessionMessageHandlerOptions['storedSessionUsageReporter'];
  sessionDirectory?: ISessionMessageHandlerOptions['sessionDirectory'];
  settingsReporter?: ISessionMessageHandlerOptions['settingsReporter'];
  driverId?: TDriverId;
  surface?: TUsageSurface;
  /**
   * Host-granted role of this connection, `drive` unless set. The caller owns the socket, so it
   * decides any lowering itself, for example with `resolveSurfaceRole`.
   */
  role?: TSessionSurfaceRole;
}

export interface IWsTransport extends ITransportAdapter<IProtocolSession> {
  onMessage: ((data: string) => void) | null;
}

export function createWsTransport(options: IWsTransportOptions): IWsTransport {
  let session: IProtocolSession | null = null;
  let cleanup: (() => void) | null = null;
  const lifecycleError = (code: ITransportLifecycleError['code']): ITransportLifecycleError =>
    Object.assign(new Error(`WebSocket transport ${code}.`), {
      name: 'TransportLifecycleError' as const,
      code,
      transportName: 'ws',
    });

  const transport: IWsTransport = {
    name: 'ws',
    lifecycle: Object.freeze({ kind: 'service' }),
    onMessage: null,
    attach(s: IProtocolSession) {
      session = s;
    },
    async start() {
      if (!session) throw lifecycleError('not-attached');
      if (cleanup) throw lifecycleError('already-started');
      // This adapter is the carrier here, so it builds the connection's outbound boundary
      // from its own injected sink, backpressure reading and failure policy, then passes it down.
      const deliver = createOutboundDelivery(
        options.send,
        (error, event) => {
          handler.cleanup();
          cleanup = null;
          transport.onMessage = null;
          options.onDeliveryError?.(error, event);
        },
        options.pendingBytes,
      );
      const handler = createSessionMessageHandler({
        session,
        deliver,
        ...(options.role ? { role: options.role } : {}),
        ...(options.driverId ? { driverId: options.driverId } : {}),
        ...(options.surface ? { surface: options.surface } : {}),
        ...(options.personalUsageReporter
          ? { personalUsageReporter: options.personalUsageReporter }
          : {}),
        ...(options.usageReporter ? { usageReporter: options.usageReporter } : {}),
        ...(options.storedSessionUsageReporter
          ? { storedSessionUsageReporter: options.storedSessionUsageReporter }
          : {}),
        ...(options.sessionDirectory ? { sessionDirectory: options.sessionDirectory } : {}),
        ...(options.settingsReporter ? { settingsReporter: options.settingsReporter } : {}),
      });
      cleanup = handler.cleanup;
      this.onMessage = handler.onMessage;
    },
    async stop() {
      cleanup?.();
      cleanup = null;
      this.onMessage = null;
      session = null;
    },
  };
  return transport;
}
