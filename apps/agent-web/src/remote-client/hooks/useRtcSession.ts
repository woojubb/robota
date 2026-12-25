/**
 * React hook that connects to a paired host over WebRTC and reconstructs conversation
 * state from the TServerMessage stream.
 *
 * The transport-neutral session reducer (`useSessionClient`) and its state/handle types live in
 * `@robota-sdk/agent-ui-web` (the GUI presentation core). This module owns only the browser-remote
 * (WebRTC) surface: it widens the status union with the RTC pairing/failed states and wires the RTC client.
 */

import {
  useSessionClient,
  type IWsSessionState,
  type TMakeSessionClient,
  type TConnectionStatus,
} from '@robota-sdk/agent-ui-web';
import { useCallback, useMemo, useState } from 'react';

import { createDeviceCredentialStore, createIndexedDbBackend } from '../client/device-credential-store';
import {
  createRtcSessionClient,
  type IRtcSessionClientOptions,
  type TRtcConnectionStatus,
} from '../client/rtc-session-client';

/** The connection status shown by the browser-remote UI — the WS statuses plus the RTC pairing/failed states. */
export type TSessionStatus = TConnectionStatus | TRtcConnectionStatus;

export interface IRtcSessionState extends IWsSessionState<TSessionStatus> {
  /** This browser could not save the pairing: the session goes on, but a drop may not heal itself. */
  readonly pairingUnsaved: boolean;
}

/** Connect to a paired host over WebRTC. Memoized on the primitive connection fields. */
export function useRtcSession(
  options: Pick<
    IRtcSessionClientOptions,
    'cryptoContext' | 'relayUrl' | 'rendezvous' | 'secret' | 'iceServers' | 'forceTurn'
  > & { readonly credentialDatabase: string },
): IRtcSessionState {
  const { credentialDatabase, cryptoContext, relayUrl, rendezvous, secret, iceServers, forceTurn } = options;
  // A stable per-session credential store (IndexedDB) so first-pair enrolls this device.
  const deviceCredentials = useMemo(() => createDeviceCredentialStore(createIndexedDbBackend(credentialDatabase)), [credentialDatabase]);
  const [pairingUnsaved, setPairingUnsaved] = useState(false);
  const makeClient = useCallback<TMakeSessionClient<TSessionStatus>>(
    (cb) =>
      createRtcSessionClient(
        {
          cryptoContext,
          relayUrl,
          rendezvous,
          secret,
          ...(iceServers ? { iceServers } : {}),
          ...(forceTurn ? { forceTurn } : {}),
          deviceCredentials,
        },
        {
          ...cb,
          onCredentialSettled: (outcome) => {
            if (!outcome.saved) console.error('The pairing could not be saved.', outcome.error);
            setPairingUnsaved(!outcome.saved);
          },
        },
      ),
    [cryptoContext, relayUrl, rendezvous, secret, iceServers, forceTurn, deviceCredentials],
  );
  return { ...useSessionClient<TSessionStatus>(makeClient), pairingUnsaved };
}
