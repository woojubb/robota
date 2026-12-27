import {
  CenteredChrome,
  ProductIdentityProvider,
  useProductIdentity,
  type IWebProductIdentity,
  SessionSurface,
  rememberSessionForRestore,
  useWsSession,
  useSessionClient,
  type IClientTrustQuestion,
  type TClientTrustChoice,
  type IWsSessionState,
  type TMakeSessionClient,
} from '@robota-sdk/agent-ui-web/client';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';

import { Action, ProductMark } from '@robota-sdk/product-design';

import { useWorkspaceRecovery, useWorkspaceSession } from './use-workspace-recovery.js';

import type { IGuiHost } from './gui-host.js';

/**
 * The GUI compose-root: a thin binding over the GUI presentation core (`@robota-sdk/agent-ui-web`). It
 * owns NO session/command/permission logic — the sidecar owns everything below the wire, and the host
 * (desktop bridge or browser page) only says where that sidecar is.
 */

function WsSessionView({ url, host }: { url: string; host: IGuiHost }): React.ReactElement {
  const state = useWsSession(url);
  return <SessionView state={state} host={host} />;
}

function WorkspaceSessionView({ url, host }: { url: string; host: IGuiHost }): React.ReactElement {
  const state = useWorkspaceSession(url, host.recoverRuntime);
  const [detail, setDetail] = useState<string>();
  useEffect(() => {
    if (state.sessionReady) {
      setDetail(undefined);
      return;
    }
    return host.onState((phase, message) => {
      if (phase === 'starting') setDetail(message);
    });
  }, [host, state.sessionReady]);
  if (state.connectionLost) return <WorkspaceAccess detail={detail} />;
  return <SessionView state={state} host={host} localWorkspace recoveryDetail={state.sessionReady ? undefined : detail} />;
}

function PortSessionView({ makeClient, host }: { makeClient: TMakeSessionClient; host: IGuiHost }): React.ReactElement {
  const state = useSessionClient(makeClient);
  if (host.secureMode && state.status !== 'connected') {
    return <CenteredChrome tone="muted">Secure conversation is locked. Choose File → Unlock Secure Conversation to open it.</CenteredChrome>;
  }
  return <SessionView state={{ ...state, connectionLost: state.status === 'disconnected' || state.status === 'error' }} host={host} />;
}

function SessionView({
  state,
  host,
  localWorkspace = false,
  recoveryDetail,
}: {
  state: IWsSessionState;
  host: IGuiHost;
  localWorkspace?: boolean;
  recoveryDetail?: string;
}): React.ReactElement {
  const { storage } = useProductIdentity();
  useEffect(() => {
    if (state.status === 'connected' && state.sessionReady !== false) host.signalReady();
  }, [state.status, state.sessionReady, host]);
  // The desktop app's ⌘,/Ctrl+, menu item, beside the gear button `SessionSurface`
  // already renders — both call the same `openSettings`.
  const { openSettings } = state;
  useEffect(() => host.onOpenSettings(openSettings), [host, openSettings]);
  const restart = host.restartRuntime;
  const currentSessionId = state.sessionListing?.currentSessionId ?? null;
  // A native skill selection belongs only to the current chat and connection.
  useLayoutEffect(() => () => host.invalidateSelection?.(), [
    host, state.status, state.sessionStatus?.sessionId, currentSessionId,
  ]);
  const onReconnect = restart && !host.secureMode && !localWorkspace
    ? async (): Promise<void> => {
        if (currentSessionId) rememberSessionForRestore(storage.browserNamespace, currentSessionId);
        await restart();
      }
    : undefined;
  const [showActivity, setShowActivity] = useState(false);
  return (
    <div className="conversation-layout" data-activity={showActivity ? 'open' : 'closed'}>
      {recoveryDetail ? (
        <div role="status" className="max-h-40 overflow-auto whitespace-pre-wrap break-words px-5 py-3 text-[14px]">
          {recoveryDetail}
        </div>
      ) : null}
      <SessionSurface
        state={state}
        surface={host.kind === 'desktop' ? 'app' : 'CLI · Local'}
        personalUsageEnabled
        sessionBoundComposer={localWorkspace}
        draftMode={host.secureMode ? 'volatile' : 'persistent'}
        onReconnect={onReconnect}
        pickFiles={host.pickFiles}
        getPathForFile={host.getPathForFile}
        onOpenMemoryInEditor={host.openMemoryInEditor}
        appViewSandboxUrl={host.secureMode ? undefined : new URL('app-sandbox.html', document.baseURI).href}
      />
      <button
        type="button"
        className="activity-toggle"
        aria-expanded={showActivity}
        onClick={() => setShowActivity((value) => !value)}
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M1 10h4l3-7 4 14 3-7h4" strokeLinejoin="round" />
        </svg>
        Agent activity
        <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M5 13l5-5 5 5" />
        </svg>
      </button>
    </div>
  );
}

function WorkspaceAccess({ detail }: { detail?: string }): React.ReactElement {
  return (
    <CenteredChrome tone="muted">
      <span role="alert">{detail ?? 'Choose File → Open Folder… to open a workspace you can access.'}</span>
    </CenteredChrome>
  );
}

function StartupFailure({ host, detail }: { host: IGuiHost; detail?: string }): React.ReactElement {
  const recovery = useWorkspaceRecovery(host.recoverRuntime);
  if (host.recoverRuntime) {
    if (recovery === 'unavailable') return <WorkspaceAccess detail={detail} />;
    return (
      <CenteredChrome tone="muted">
        <span role="status">Opening your workspace…</span>
        {recovery === 'retry' && detail ? (
          <pre className="mt-4 max-h-64 overflow-auto whitespace-pre-wrap break-words text-left">{detail}</pre>
        ) : null}
      </CenteredChrome>
    );
  }
  return (
    <div role="alert" className="flex h-full flex-col">
      <CenteredChrome tone="fatal">
        <FatalDetail detail={detail} retry={host.restartRuntime} />
      </CenteredChrome>
    </div>
  );
}

function FatalDetail({
  detail,
  retry,
}: {
  detail?: string;
  retry?: () => Promise<void>;
}): React.ReactElement {
  const [retrying, setRetrying] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const tryAgain = (): void => {
    if (!retry) return;
    setRetrying(true);
    setFailed(null);
    retry().catch((error: unknown) => {
      setRetrying(false);
      setFailed(error instanceof Error ? error.message : String(error));
    });
  };
  return (
    <>
      {detail ? (
        <>
          The agent process stopped:
          <pre className="mt-4 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-card p-4 text-left font-mono text-[12.5px] leading-relaxed text-muted-foreground">
            {detail}
          </pre>
        </>
      ) : (
        'The agent process stopped. Personal Usage is unavailable.'
      )}
      {retry ? (
        <div className="mt-4">
          <Action
            label={retrying ? 'Trying again…' : 'Try again'}
            isDisabled={retrying}
            onClick={tryAgain}
          />
        </div>
      ) : (
        <p className="mt-3">Restart the app to reconnect.</p>
      )}
      {failed ? <p className="mt-3 text-[13px] text-destructive">{failed}</p> : null}
    </>
  );
}

/**
 * The folder is not trusted yet: nothing has started. Trusting it lets the session load
 * the project's own configuration; Restricted starts without it; Quit closes the app.
 */
function TrustQuestion({
  question,
  answer,
}: {
  question: IClientTrustQuestion;
  answer: (choice: TClientTrustChoice) => Promise<{ error?: string }>;
}): React.ReactElement {
  const { identity } = useProductIdentity();
  const [answering, setAnswering] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const choose = (choice: TClientTrustChoice): void => {
    setAnswering(true);
    setFailed(null);
    answer(choice).then(
      (result) => {
        // On success the host reloads the page; an error keeps the question up with the reason.
        if (result.error !== undefined) {
          setAnswering(false);
          setFailed(result.error);
        }
      },
      (error: unknown) => {
        setAnswering(false);
        setFailed(error instanceof Error ? error.message : String(error));
      },
    );
  };
  return (
    <div role="dialog" aria-labelledby="trust-title" className="folder-access">
      <main>
        <div className="access-brand"><ProductMark size={32} /> {identity.displayName}</div>
        <h1 id="trust-title">Do you trust this folder?</h1>
        <p className="access-folder">
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M2.5 6a2 2 0 0 1 2-2h5l2.5 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z"/>
          </svg>
          <bdi>{question.folder}</bdi>
        </p>
        <p>
          Trusting this folder lets {identity.displayName} use the project&apos;s own settings, hooks, skills and MCP servers.
        </p>
        <p>If you’re unsure, start Restricted to work without them.</p>
        {question.loads.length > 0 ? (
          <details>
            <summary>Details</summary>
            <pre aria-label="What trust would load">{question.loads.join('\n')}</pre>
          </details>
        ) : null}
        {failed ? <p role="alert">{failed}</p> : null}
        <div className="access-choices">
          <Action label="Start Restricted" variant="primary" onClick={() => choose('restricted')} isDisabled={answering} size="lg" />
          <Action label="Trust folder" onClick={() => choose('trust')} isDisabled={answering} variant="secondary" size="lg" />
          <Action label="Quit" onClick={() => choose('quit')} isDisabled={answering} variant="ghost" size="lg" />
        </div>
      </main>
    </div>
  );
}

/** Resolve the endpoint from the host, watch for a fatal sidecar state, then mount. */
export function App({ host, product }: { host: IGuiHost; product: IWebProductIdentity }): React.ReactElement {
  return <ProductIdentityProvider value={product}><AppContent host={host} /></ProductIdentityProvider>;
}

function AppContent({ host }: { host: IGuiHost }): React.ReactElement {
  // A host object can be selected again; each selection must pass its own trust check.
  const generation = useMemo(() => ({}), [host]);
  const [endpoint, setEndpoint] = useState<{ generation: object; url: string } | null>(null);
  const [portGeneration, setPortGeneration] = useState<object | null>(null);
  // `detail` is what the sidecar said before it stopped — the reason, and often the fix.
  const [fatal, setFatal] = useState<{ generation: object; detail?: string } | null>(null);
  // Asked before the endpoint: in a folder not trusted yet the host starts nothing until the answer.
  const [trust, setTrust] = useState<{ generation: object; question: IClientTrustQuestion } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = host.onState((state, detail) => {
      if (!cancelled && state === 'fatal') setFatal(detail ? { generation, detail } : { generation });
    });
    void (async () => {
      const question = (await host.trustQuestion?.()) ?? null;
      if (cancelled) return;
      if (question) {
        setTrust({ generation, question });
        return;
      }
      if (host.makeSessionClient) {
        setPortGeneration(generation);
        return;
      }
      const endpoint = await host.getEndpoint();
      if (!cancelled && endpoint) setEndpoint({ generation, url: endpoint });
    })();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [host, generation]);

  if (fatal?.generation === generation) {
    return <StartupFailure host={host} detail={fatal.detail} />;
  }
  if (trust?.generation === generation && host.answerTrust) {
    return <TrustQuestion question={trust.question} answer={host.answerTrust} />;
  }
  if (portGeneration === generation && host.makeSessionClient) {
    return <PortSessionView makeClient={host.makeSessionClient} host={host} />;
  }
  if (endpoint?.generation !== generation) {
    return (
      <CenteredChrome tone="muted">
        {host.recoverRuntime ? 'Opening your workspace…' : 'Starting the agent…'}
      </CenteredChrome>
    );
  }
  if (host.recoverRuntime) {
    return <WorkspaceSessionView url={endpoint.url} host={host} />;
  }
  return <WsSessionView url={endpoint.url} host={host} />;
}
