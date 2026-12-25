'use client';

import { ProductIdentityProvider, type IWebProductIdentity } from '@robota-sdk/agent-ui-web';
import type { IIdentityContext } from '@robota-sdk/agent-remote-pairing';

import {
  ConversationView,
  PermissionPrompt,
  ProductMark,
  ProductWordmark,
} from '@robota-sdk/agent-ui-web';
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
  return <ProductIdentityProvider value={props.product}><RemoteClientContent {...props} /></ProductIdentityProvider>;
}

function RemoteClientContent({ href, cryptoContext, credentialDatabase }: IRemoteClientProps): React.ReactElement {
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
      <main className="agent-ui flex h-full min-h-screen items-center justify-center bg-background p-8">
        <div className="flex max-w-md flex-col items-center gap-4 text-center">
          <ProductMark size={40} />
          <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Cannot pair</h1>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            {parsed.error ?? 'Invalid pairing link.'}
          </p>
          <p className="text-[14px] text-subtle">
            Open the QR code or link shown by <code className="font-mono">/remote-control</code> on
            the host.
          </p>
        </div>
      </main>
    );
  }

  return <RemoteClientConnected location={parsed.location} cryptoContext={cryptoContext} credentialDatabase={credentialDatabase} />;
}

/** Where the pairing stands, as the title bar's dot. */
function statusTone(status: TSessionStatus): 'live' | 'waiting' | 'stopped' {
  if (status === 'connected') return 'live';
  if (status === 'failed' || status === 'refused' || status === 'error') return 'stopped';
  return 'waiting';
}

const DOT: Record<ReturnType<typeof statusTone>, string> = {
  live: 'bg-accent status-glow',
  waiting: 'bg-warning animate-pulse',
  stopped: 'bg-destructive',
};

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
    <div className="agent-ui flex h-screen w-screen flex-col overflow-hidden bg-background">
      <header className="flex h-12 flex-shrink-0 items-center gap-3 px-5">
        <ProductWordmark surface="remote" />
        <span className="ml-auto flex items-center gap-2 text-[13px] text-muted-foreground">
          <span className={`h-2 w-2 rounded-full ${DOT[tone]}`} />
          <span role="status">{STATUS_LABEL[session.status]}</span>
        </span>
      </header>
      {session.pairingUnsaved ? (
        <p role="alert" className="flex-shrink-0 px-5 pb-2 text-[13px] text-muted-foreground">
          This browser could not save the pairing, so a dropped connection may not come back by
          itself. If it does not, open a fresh link from{' '}
          <code className="font-mono">/remote-control</code> on the host.
        </p>
      ) : null}
      {/* ConversationView is itself a `main` landmark once rendered; this wrapper stays a
          plain div in that case so the two are never nested. Otherwise this component owns the page's
          ONE `main` landmark itself (a host has no way to know a placeholder state needs one too). */}
      {hasConversation || tone === 'live' ? (
        <div className="min-h-0 flex-1">
          <ConversationView
            messages={session.messages}
            activeTools={session.activeTools}
            streamingText={session.streamingText}
            isThinking={session.isThinking}
            ownDriverId={session.ownDriverId}
          />
        </div>
      ) : (
        <main className="flex min-h-0 flex-1 items-center justify-center p-8">
          <div className="gui-rise flex max-w-md flex-col items-center gap-4 text-center">
            <ProductMark size={40} />
            <p className="text-[18px] font-medium">{STATUS_LABEL[session.status]}</p>
            {tone === 'stopped' ? (
              <p className="text-[15px] text-muted-foreground">
                Open a fresh link from <code className="font-mono">/remote-control</code> on the
                host to try again.
              </p>
            ) : null}
          </div>
        </main>
      )}
      <PermissionPrompt
        prompts={session.pendingPrompts}
        onAnswerPermission={session.answerPermission}
        onAnswerAsk={session.answerAsk}
        ownDriverId={session.ownDriverId}
      />
    </div>
  );
}
