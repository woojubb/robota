import {
  createWsSessionClient,
  rememberSessionForRestore,
  useProductIdentity,
  useSessionClient,
  type TMakeSessionClient,
  type IWsSessionState,
} from '@robota-sdk/agent-ui-web/client';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

import type { IGuiHost } from './gui-host.js';

type TRecover = NonNullable<IGuiHost['recoverRuntime']>;
type TRecovery = Awaited<ReturnType<TRecover>>;

// Give the socket a moment to settle. A persistent launch failure must not spin up a busy loop.
const INITIAL_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** The SDK repairs the original socket. Only the local shell can find a replacement workspace. */
export function useWorkspaceRecovery(recover: TRecover | undefined, retrySocket?: () => void) {
  const [result, setResult] = useState<TRecovery>();
  const pending = useRef<Promise<TRecovery> | null>(null);
  const retry = useEffectEvent(() => retrySocket?.());
  useEffect(() => {
    if (!recover) {
      setResult(undefined);
      return;
    }
    let cancelled = false;
    let delay = INITIAL_DELAY_MS;
    const attempt = async (): Promise<void> => {
      // Even a brief successful connection followed by another loss can overlap an IPC request.
      pending.current ??= recover().catch(() => 'retry' as const).finally(() => {
        pending.current = null;
      });
      const response = await pending.current;
      if (cancelled) return;
      setResult(response);
      if (response !== 'retry') return;
      retry();
      delay = Math.min(delay * 2, MAX_DELAY_MS);
      timer = setTimeout(attempt, delay);
    };
    let timer = setTimeout(attempt, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [recover]);
  return result;
}

/**
 * The SDK briefly reports the primary chat as bound while restoring another one. Its local
 * WebSocket hook does not expose this transition. Observe the SDK's switch so the composer
 * cannot submit to that interim chat. The SDK still owns selection, transport and retries.
 */
export function useWorkspaceSession(url: string, recover: TRecover | undefined): IWsSessionState {
  const { storage } = useProductIdentity();
  const socket = useRef<ReturnType<typeof createWsSessionClient> | null>(null);
  const [switchingTo, setSwitchingTo] = useState<string>();
  const makeClient = useCallback<TMakeSessionClient>((callbacks) => {
    const client = createWsSessionClient(url, {
      onStatusChange(status) {
        if (status === 'connected') setSwitchingTo(undefined);
        callbacks.onStatusChange(status);
      },
      onMessage(message) {
        if (message.type === 'session_switched' || message.type === 'session_change_failed') {
          setSwitchingTo(undefined);
        }
        callbacks.onMessage(message);
      },
    });
    socket.current = client;
    return {
      ...client,
      send(message) {
        if (message.type === 'switch-session') setSwitchingTo(message.sessionId);
        client.send(message);
      },
    };
  }, [url]);
  const state = useSessionClient(makeClient);
  const disconnected = state.status !== 'connected';
  const id = state.sessionStatus?.sessionId;
  // A replacement endpoint reloads the page to pin its port. Persist only the intended chat,
  // never a turn. Another loss before the new binding must not save the temporary primary chat.
  const target = switchingTo ?? state.boundSessionId;
  useLayoutEffect(() => {
    if (target) rememberSessionForRestore(storage.browserNamespace, target);
  }, [target, storage.browserNamespace]);
  const recovery = useWorkspaceRecovery(disconnected ? recover : undefined, () => {
    if (socket.current?.status() === 'disconnected') socket.current.connect();
  });
  // An initial list failure leaves the socket open but the composer unbound. Reopen the same
  // socket to re-arm the SDK's saved selection. Never restart the runtime for a listing error.
  const lastFailure = useRef<IWsSessionState['sessionsError']>(null);
  const delay = useRef(INITIAL_DELAY_MS);
  const { sessionsError, boundSessionId } = state;
  useEffect(() => {
    if (boundSessionId) {
      delay.current = INITIAL_DELAY_MS;
      lastFailure.current = null;
      return;
    }
    if (disconnected || !sessionsError || lastFailure.current === sessionsError) return;
    const timer = setTimeout(() => {
      const client = socket.current;
      if (client?.status() !== 'connected') return;
      lastFailure.current = sessionsError;
      delay.current = Math.min(MAX_DELAY_MS, delay.current * 2);
      client.disconnect();
      client.connect();
    }, delay.current);
    return () => clearTimeout(timer);
  }, [boundSessionId, disconnected, sessionsError]);
  const ready = !disconnected && !switchingTo && id !== undefined && state.isBoundToSession(id);
  const unavailable = disconnected && recovery === 'unavailable';
  return { ...state, sessionReady: ready, openingChat: !ready && !unavailable, connectionLost: unavailable };
}
