/**
 * Browser WebSocket client for a running agent-cli sidecar session.
 * Wraps the native WebSocket API with the typed messages of `@robota-sdk/agent-transport`.
 */

import { decodeFrame, decodeServerMessage } from '@robota-sdk/agent-transport/client';

import type { TServerMessage, TClientMessage } from '@robota-sdk/agent-transport';

export type { TServerMessage, TClientMessage };

export type TConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface IWsSessionClientCallbacks {
  onMessage: (msg: TServerMessage) => void;
  onStatusChange: (status: TConnectionStatus) => void;
  /**
   * The connection is gone for good: the retries ran out without reaching the server again. The status
   * stays `disconnected`; this is what tells a host the runtime is not coming back by itself.
   */
  onGiveUp?: () => void;
}

export interface IWsSessionClient {
  connect: () => void;
  disconnect: () => void;
  send: (msg: TClientMessage) => void;
  confirmConnection: () => void;
  status: () => TConnectionStatus;
}

const RECONNECT_DELAY_MS = 2000;
const MAX_RECONNECT_ATTEMPTS = 10;
const HOSTED_MAX_RECONNECT_ATTEMPTS = 30;
const HOSTED_CONNECT_TIMEOUT_MS = 8000;

export function createWsSessionClient(
  url: string,
  callbacks: IWsSessionClientCallbacks,
  { hosted = false }: { hosted?: boolean } = {},
): IWsSessionClient {
  let ws: WebSocket | null = null;
  let currentStatus: TConnectionStatus = 'disconnected';
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempts = 0;
  let intentionalDisconnect = false;

  function setStatus(s: TConnectionStatus): void {
    currentStatus = s;
    callbacks.onStatusChange(s);
  }

  function scheduleReconnect(): void {
    if (intentionalDisconnect) return;
    if (reconnectAttempts >= (hosted ? HOSTED_MAX_RECONNECT_ATTEMPTS : MAX_RECONNECT_ATTEMPTS)) {
      callbacks.onGiveUp?.();
      return;
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      reconnectAttempts++;
      doConnect();
    }, RECONNECT_DELAY_MS);
  }

  function doConnect(): void {
    setStatus('connecting');
    const socket = new WebSocket(url);
    ws = socket;
    if (hosted) {
      connectTimer = setTimeout(() => {
        if (ws !== socket) return;
        ws = null;
        socket.close();
        setStatus('disconnected');
        scheduleReconnect();
      }, HOSTED_CONNECT_TIMEOUT_MS);
    }

    socket.onopen = (): void => {
      if (ws !== socket) return;
      clearTimeout(connectTimer);
      if (!hosted) reconnectAttempts = 0;
      setStatus('connected');
      // A hosted tab reads history only once the host confirms the intended chat.
      if (!hosted) send({ type: 'get-messages' });
    };

    socket.onmessage = (event: MessageEvent): void => {
      if (ws !== socket) return;
      const data = event.data;
      if (typeof data !== 'string') return;
      // `raw → owner decoder → typed`. A malformed frame (invalid JSON or an invalid
      // shape) must not throw inside the handler (it would break the socket's message pump and
      // freeze the UI) and must not be cast onward; surface it via the normal path.
      const decoded = decodeFrame(data, decodeServerMessage);
      if (!decoded.ok) {
        callbacks.onMessage({
          type: 'protocol_error',
          message: `Malformed message from server (${decoded.reason})`,
        });
        return;
      }
      callbacks.onMessage(decoded.message);
    };

    socket.onclose = (event): void => {
      if (ws !== socket) return;
      clearTimeout(connectTimer);
      ws = null;
      setStatus('disconnected');
      if (hosted && event.code === 1008) callbacks.onGiveUp?.();
      else scheduleReconnect();
    };

    socket.onerror = (): void => {
      if (ws === socket) setStatus('error');
    };
  }

  function connect(): void {
    if (ws !== null) return;
    intentionalDisconnect = false;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    doConnect();
  }

  function disconnect(): void {
    intentionalDisconnect = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    clearTimeout(connectTimer);
    const socket = ws;
    ws = null;
    socket?.close();
    setStatus('disconnected');
  }

  function send(msg: TClientMessage): void {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  return {
    connect,
    disconnect,
    send,
    status: () => currentStatus,
    confirmConnection: () => {
      reconnectAttempts = 0;
    },
  };
}
