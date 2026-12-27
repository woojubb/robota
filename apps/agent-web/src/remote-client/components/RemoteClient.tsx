'use client';

import { ProductIdentityProvider, type IWebProductIdentity } from '@robota-sdk/agent-ui-web';
import type { IIdentityContext } from '@robota-sdk/agent-remote-pairing';

import { ConversationView, PermissionPrompt, useProductIdentity } from '@robota-sdk/agent-ui-web';
import { ProductMark } from '@robota-sdk/product-design';
import React, { useMemo } from 'react';

import { parseRemoteClientLocation } from '../client/parse-remote-location';
import { useRtcSession, type TSessionStatus } from '../hooks/useRtcSession';

/**
 * Browser remote client root. Reads its connection inputs from its own URL
 * (relay ← query, rendezvous + secret ← fragment), pairs with the host over WebRTC, and co-drives the
 * session — rendering the pairing-UX states and the owner's permission/ask prompts. Its root carries the
 * GUI surface's `agent-ui` scope, so it looks like the desktop app on any host that loads the surface
 * styles, without touching that host's own tokens.
 */

const STATUS_LABEL: Record<TSessionStatus, string> = {
  disconnected: 'Disconnected',
  connecting: 'Connecting to relay…',
  pairing: 'Pairing with host…',
  'awaiting-approval': 'Waiting for the host to approve this connection…',
  connected: 'Connected',
  refused: 'The host did not approve this connection',
  failed: 'Pairing failed',
  error: 'Error',
};

interface IRemoteClientProps {
  readonly product: IWebProductIdentity;
  readonly cryptoContext: IIdentityContext;
  readonly credentialDatabase: string;
  /** The page href (defaults to `window.location.href`; injectable for tests). */
  href?: string;
}

export function RemoteClient(props: IRemoteClientProps): React.ReactElement {
  return (
    <ProductIdentityProvider value={props.product}>
      <RemoteClientContent {...props} />
    </ProductIdentityProvider>
  );
}

function RemoteClientContent({
  href,
  cryptoContext,
  credentialDatabase,
}: IRemoteClientProps): React.ReactElement {
  const parsed = useMemo(() => {
    try {
      return { location: parseRemoteClientLocation(href ?? window.location.href), error: null };
    } catch (e) {
      return { location: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [href]);

  if (parsed.error || !parsed.location) {
    // `RemoteClient` owns the page's ONE `main` landmark in every state it can be
    // in — a host has no way to know which of its states, if any, already supplies one. This state
    // (an unusable pairing link) never reaches `ConversationView`, so it is the one to carry it here.
    return (
      <main className="agent-ui remote-client">
        <RemoteHeader />
        <div className="pairing-guide">
          <div>
            <ConnectionDiagram />
            <h1>Cannot pair</h1>
            <PairingSteps />
            <details>
              <summary>Connection details</summary>
              <p>{parsed.error ?? 'Invalid pairing link.'}</p>
            </details>
          </div>
        </div>
      </main>
    );
  }

  return (
    <RemoteClientConnected
      location={parsed.location}
      cryptoContext={cryptoContext}
      credentialDatabase={credentialDatabase}
    />
  );
}

/** Where the pairing stands, as the title bar's dot. */
function statusTone(status: TSessionStatus): 'live' | 'waiting' | 'stopped' {
  if (status === 'connected') return 'live';
  if (status === 'failed' || status === 'refused' || status === 'error') return 'stopped';
  return 'waiting';
}

function RemoteHeader({ status }: { status?: TSessionStatus }): React.ReactElement {
  const { identity } = useProductIdentity();
  return (
    <header className="remote-header">
      <ProductMark size={30} />
      <strong>{identity.displayName}</strong>
      <span>Remote</span>
      {status && (
        <span role="status" data-tone={statusTone(status)}>
          {STATUS_LABEL[status]}
        </span>
      )}
    </header>
  );
}

function ConnectionDiagram(): React.ReactElement {
  return (
    <svg
      className="connection-diagram"
      aria-hidden="true"
      viewBox="0 0 168 76"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="4" y="8" width="81" height="49" rx="6" />
      <path d="M44 58v10M31 68h26M18 24l6 6-6 6m12 0h10" />
      <path strokeDasharray="2 6" d="M91 35h35" />
      <circle cx="108" cy="35" r="7" fill="var(--pd-highlight)" />
      <rect x="131" y="3" width="33" height="65" rx="7" />
      <path d="M144 60h7M144 11h7" />
    </svg>
  );
}

function PairingSteps(): React.ReactElement {
  return (
    <ol className="pairing-steps">
      <li>
        Run <code>/remote-control</code> on your computer.
      </li>
      <li>Scan the new QR code or open the pairing link on this device.</li>
      <li>Approve this device on your computer.</li>
    </ol>
  );
}

function RemoteClientConnected({
  location,
  cryptoContext,
  credentialDatabase,
}: {
  location: NonNullable<ReturnType<typeof parseRemoteClientLocation>>;
  cryptoContext: IIdentityContext;
  credentialDatabase: string;
}): React.ReactElement {
  const session = useRtcSession({ ...location, cryptoContext, credentialDatabase });
  const tone = statusTone(session.status);
  const hasConversation =
    session.messages.length > 0 ||
    session.activeTools.length > 0 ||
    session.isThinking ||
    session.streamingText !== '';
  return (
    <div className="agent-ui remote-client">
      <RemoteHeader status={session.status} />
      {session.pairingUnsaved ? (
        <p role="alert" className="remote-warning">
          This browser could not save the pairing, so a dropped connection may not come back by
          itself. If it does not, open a fresh link from{' '}
          <code className="font-mono">/remote-control</code> on the host.
        </p>
      ) : null}
      {/* ConversationView is itself a `main` landmark once rendered; this wrapper stays a
          plain div in that case so the two are never nested. Otherwise this component owns the page's
          ONE `main` landmark itself (a host has no way to know a placeholder state needs one too). */}
      {hasConversation ? (
        <div className="remote-transcript">
          <ConversationView
            messages={session.messages}
            activeTools={session.activeTools}
            streamingText={session.streamingText}
            isThinking={session.isThinking}
            ownDriverId={session.ownDriverId}
          />
        </div>
      ) : (
        <main className="pairing-guide">
          <div>
            <ConnectionDiagram />
            {tone === 'stopped' ? (
              <>
                <h1>Pair this device again</h1>
                <PairingSteps />
              </>
            ) : tone === 'live' ? (
              <>
                <h1>Ready to follow along</h1>
                <p>
                  Start a task on your computer. Responses and requests for your approval will
                  appear here.
                </p>
              </>
            ) : (
              <>
                <h1>
                  {session.status === 'awaiting-approval'
                    ? 'Check your computer'
                    : 'Connecting to your computer'}
                </h1>
                <p>
                  {session.status === 'awaiting-approval'
                    ? 'Approve the pairing request there only if you opened this link. Keep this tab open while you confirm.'
                    : 'Keep the session open on your computer while this device connects.'}
                </p>
              </>
            )}
          </div>
        </main>
      )}
      <div className="remote-decisions">
        <PermissionPrompt
          prompts={session.pendingPrompts}
          onAnswerPermission={session.answerPermission}
          onAnswerAsk={session.answerAsk}
          ownDriverId={session.ownDriverId}
        />
      </div>
    </div>
  );
}
