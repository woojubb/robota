/** One service: how it is signed in to, how it stands and what it may do. */
import { useState } from 'react';

import { Button, inputClass, when } from '../shell/ui.js';
import { ToolGroup } from './ToolSettings.js';
import { CaseActions } from './CaseActions.js';
import { AttentionEditor } from './AttentionEditor.js';

import type {
  IConnectorView,
  TConnectorState,
  TToolAccess,
} from '../../src/connectors/contract.js';

const STATE_LABEL: Readonly<Record<TConnectorState, string>> = {
  'not-connected': 'Not connected',
  connecting: 'Waiting for you to sign in',
  connected: 'Connected',
  checking: 'Checking connection',
  'needs-sign-in': 'Needs you to sign in again',
  failed: 'Could not connect',
};

/** What a person can do about a sign-in that failed for a reason that is theirs to act on. */
const FAILURE_HELP: Readonly<Record<string, string>> = {
  'registration-unavailable':
    'This service does not register clients automatically. Register a client with it yourself (the add form shows the redirect address to allow), then remove this connector and add it again with that client id.',
  'client-metadata-unusable':
    'This service takes a client description published at an address, but the one this agent was given cannot be used: it could not be read, is not this agent’s, or does not list this page’s redirect address. Whoever runs this agent can fix the address, or you can register a client with the service yourself.',
};

/** The state in words; a token the service stopped accepting asks for a new token, not a sign-in. */
function stateLabel(connector: IConnectorView): string {
  if (connector.auth === 'token' && connector.status.state === 'needs-sign-in') {
    return 'The service no longer accepts the token';
  }
  return STATE_LABEL[connector.status.state];
}

const SYNC_CHOICES: readonly { readonly minutes: number | null; readonly label: string }[] = [
  { minutes: null, label: 'Off' },
  { minutes: 15, label: 'Every 15 minutes' },
  { minutes: 60, label: 'Every hour' },
  { minutes: 360, label: 'Every 6 hours' },
  { minutes: 1440, label: 'Every day' },
];

export function ConnectorCard({
  connector,
  onConnect,
  onRetry,
  onDisconnect,
  onReplaceToken,
  onRemove,
  onDecide,
  onSync,
  onRunSync,
  onSaveAttention,
  onCaseAction,
  onResetCaseActions,
  onRefreshCaseActions,
  onCancelPendingCaseAction,
  unavailable,
  scopeReady,
  scopeSupported,
  pulledCount,
}: {
  readonly connector: IConnectorView;
  readonly onConnect: (typed?: { clientSecret?: string; token?: string }) => void;
  readonly onRetry: () => void;
  readonly onDisconnect: (forgetPulled: boolean) => void;
  /** Try a new token in place of the one in use; the page keeps nothing of it. */
  readonly onReplaceToken: (token: string) => void;
  readonly onRemove: (forgetPulled: boolean) => void;
  readonly onDecide: (tool: string, decision: TToolAccess | null) => void;
  readonly onSync: (everyMinutes: number | null) => void;
  readonly onRunSync: () => void;
  readonly onSaveAttention: (text: string) => Promise<void>;
  readonly onCaseAction: (tool: string, allowed: boolean) => Promise<void>;
  readonly onResetCaseActions: () => Promise<void>;
  readonly onRefreshCaseActions: () => Promise<void>;
  readonly onCancelPendingCaseAction: () => Promise<void>;
  readonly unavailable: boolean;
  readonly scopeReady: boolean;
  readonly scopeSupported: boolean;
  /** How many library claims this connector put there. */
  readonly pulledCount: () => Promise<number>;
}): React.ReactElement {
  const { status } = connector;
  const auth = connector.auth ?? 'oauth';
  // What the person types for one sign-in (a client secret, or the token of a service that takes
  // one): held here until the request goes, never stored.
  const [typed, setTyped] = useState('');
  const connect = (): void => {
    const value = typed;
    setTyped('');
    if (value === '') onConnect();
    else onConnect(auth === 'token' ? { token: value } : { clientSecret: value });
  };
  // A new token typed over the one in use: held here until the request goes, then cleared.
  const [replacement, setReplacement] = useState('');
  const replace = (): void => {
    const value = replacement;
    setReplacement('');
    onReplaceToken(value);
  };
  const idle =
    status.state !== 'connected' && status.state !== 'connecting' && status.state !== 'checking';
  const asksClientSecret = idle && auth === 'oauth' && connector.oauth?.clientId !== undefined;
  const asksToken = idle && auth === 'token';
  // What the person is being asked, and how much of the library the connector filled.
  const [asking, setAsking] = useState<
    { kind: 'disconnect' | 'remove'; pulled: number } | undefined
  >(undefined);
  const ask = async (kind: 'disconnect' | 'remove'): Promise<void> => {
    const pulled = await pulledCount().catch(() => 0);
    if (kind === 'disconnect' && pulled === 0) onDisconnect(false);
    else setAsking({ kind, pulled });
  };
  const finish = (forget: boolean): void => {
    if (asking?.kind === 'remove') onRemove(forget);
    else onDisconnect(forget);
    setAsking(undefined);
  };
  const tools = connector.tools ?? [];
  return (
    <li
      className="rounded-lg border border-border p-3"
      aria-label={`${connector.title} (${connector.id})`}
    >
      <div className="flex items-baseline gap-2">
        <h2 className="text-[14px] font-semibold">{connector.title}</h2>
        <span className="rounded bg-muted px-1.5 py-0.5 text-[11.5px] text-muted-foreground">
          {connector.kind}
        </span>
        <span
          className={`ml-auto text-[12.5px] ${status.state === 'connected' ? 'text-foreground' : 'text-muted-foreground'}`}
        >
          {stateLabel(connector)}
          {status.state === 'failed' && status.reason !== undefined ? ` (${status.reason})` : ''}
        </span>
      </div>
      <p className="break-all text-[12px] text-muted-foreground">{connector.endpoint}</p>
      <p className="break-all text-[12px] text-muted-foreground">Service ID: {connector.id}</p>
      {status.state === 'failed' &&
        status.reason !== undefined &&
        FAILURE_HELP[status.reason] !== undefined && (
          <p className="mt-1 text-[12.5px]">{FAILURE_HELP[status.reason]}</p>
        )}
      {auth === 'none' && (
        <p className="text-[12px] text-muted-foreground">This service needs no sign-in.</p>
      )}
      {status.state === 'connected' && status.scope !== undefined && (
        <p className="mt-1 break-words text-[12.5px]">
          <span className="text-muted-foreground">The service says you allowed: </span>
          <span className="font-mono">{status.scope}</span>
        </p>
      )}
      {status.state === 'connecting' && status.authorizationUrl !== undefined && (
        <p className="mt-2 text-[13px]">
          <a
            href={status.authorizationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline"
          >
            Open the sign-in page
          </a>{' '}
          <span className="text-muted-foreground">
            in this browser, sign in once and allow access; this page updates when you are back.
          </span>
        </p>
      )}
      {status.state === 'connected' && (
        <>
          {tools.length === 0 && (
            <p className="mt-2 text-[13px] text-muted-foreground">This service offers no tools.</p>
          )}
          <ToolGroup
            title="Reads"
            note="your agent may use these on its own"
            tools={tools.filter((tool) => tool.access === 'read')}
            onDecide={onDecide}
          />
          <ToolGroup
            title="Writes"
            note="anything that changes or sends waits for your approval, every time"
            tools={tools.filter((tool) => tool.access === 'write')}
            onDecide={onDecide}
          />
          <ToolGroup
            title="Blocked"
            note="never used"
            tools={tools.filter((tool) => tool.access === 'blocked')}
            onDecide={onDecide}
          />
        </>
      )}
      <CaseActions
        connector={connector}
        unavailable={unavailable}
        ready={scopeReady}
        supported={scopeSupported}
        onChange={onCaseAction}
        onReset={onResetCaseActions}
        onRefresh={onRefreshCaseActions}
        onFinishDisconnect={() => onDisconnect(false)}
        onCancelPending={onCancelPendingCaseAction}
      />
      {status.state === 'connected' && (
        <section aria-label="Keep up to date" className="mt-3 border-t border-border pt-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold">Keep your library up to date</h3>
            <select
              aria-label={`How often to check ${connector.title}`}
              className="ml-auto rounded-md border border-border bg-background px-1.5 py-1 text-[12.5px]"
              value={String(connector.sync?.everyMinutes ?? 'off')}
              onChange={(event) =>
                onSync(event.target.value === 'off' ? null : Number(event.target.value))
              }
            >
              <option value="off">Off</option>
              {SYNC_CHOICES.filter((choice) => choice.minutes !== null).map((choice) => (
                <option key={choice.minutes} value={String(choice.minutes)}>
                  {choice.label}
                </option>
              ))}
              {connector.sync !== undefined &&
                !SYNC_CHOICES.some((choice) => choice.minutes === connector.sync?.everyMinutes) && (
                  <option value={String(connector.sync.everyMinutes)}>
                    Every {connector.sync.everyMinutes} minutes
                  </option>
                )}
            </select>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Each check reads the service and files the facts worth keeping in your Library, marked
            with where they came from. It cannot change anything at the service.
          </p>
          {connector.sync !== undefined && (
            <p className="mt-1 flex items-center gap-2 text-[12.5px]">
              <span>
                Last checked: {when(connector.sync.lastRunAt)}.{' '}
                {connector.sync.status === 'paused'
                  ? 'Paused in your Goals: Check now runs it once and starts it again.'
                  : connector.sync.status === 'running' || connector.sync.status === 'waiting'
                    ? 'Checking now.'
                    : `Next: ${when(connector.sync.nextRunAt)}.`}
              </span>
              <Button onClick={onRunSync}>Check now</Button>
            </p>
          )}
          <AttentionEditor connector={connector} onSave={onSaveAttention} />
        </section>
      )}
      {asksClientSecret && (
        <p className="mt-2 text-[12px] text-muted-foreground">
          Type the client secret again for each sign-in: this page does not keep it.
        </p>
      )}
      {asksToken && (
        <p className="mt-2 text-[12px] text-muted-foreground">
          Paste the token the service gave you. Your agent keeps it in an owner-only file and does
          not show it again.{' '}
          {connector.tokenHeader === undefined
            ? 'It is sent as a bearer token.'
            : `It is sent in the ${connector.tokenHeader} header.`}
        </p>
      )}
      {status.state === 'connected' && auth === 'token' && (
        <section aria-label="Replace token" className="mt-3 border-t border-border pt-2">
          <h3 className="text-[13px] font-semibold">Replace the token</h3>
          <p className="text-[12px] text-muted-foreground">
            Paste a new token. Your agent tries it first and uses it only if the service accepts it;
            until then it keeps using the token it has, and nothing is disconnected.
          </p>
          <div className="mt-1 flex items-center gap-2">
            <input
              type="password"
              autoComplete="new-password"
              aria-label={`New token for ${connector.title}`}
              placeholder="New token"
              className={`${inputClass} w-56`}
              value={replacement}
              onChange={(event) => setReplacement(event.target.value)}
            />
            <Button onClick={replace} disabled={replacement.trim() === ''}>
              Replace token
            </Button>
          </div>
        </section>
      )}
      <div className="mt-3 flex items-center gap-2">
        {asksClientSecret && (
          <input
            type="password"
            autoComplete="new-password"
            aria-label={`Client secret for ${connector.title}, if the service gave you one`}
            placeholder="Client secret (if given)"
            className={`${inputClass} w-56`}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        )}
        {asksToken && (
          <input
            type="password"
            autoComplete="new-password"
            aria-label={`Token for ${connector.title}`}
            placeholder="Token"
            className={`${inputClass} w-56`}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        )}
        {idle && (auth !== 'none' || status.state === 'failed') && (
          <Button
            tone="primary"
            onClick={auth === 'none' ? onRetry : connect}
            disabled={asksToken && typed.trim() === ''}
          >
            {auth === 'none'
              ? 'Check again'
              : status.state === 'not-connected'
                ? 'Connect'
                : 'Connect again'}
          </Button>
        )}
        {status.state === 'connecting' && <Button onClick={() => onConnect()}>Start over</Button>}
        {status.state === 'connected' && auth !== 'none' && asking === undefined && (
          <Button onClick={() => void ask('disconnect')}>Disconnect</Button>
        )}
        <span className="ml-auto flex items-center gap-2">
          {asking !== undefined ? (
            <>
              <span role="status" className="text-[12.5px] text-muted-foreground">
                {asking.kind === 'remove' ? 'Remove and revoke access?' : 'Disconnect?'}
                {asking.pulled > 0 &&
                  ` ${asking.pulled} ${asking.pulled === 1 ? 'fact' : 'facts'} in your Library came from it.`}
              </span>
              {asking.pulled > 0 ? (
                <>
                  <Button tone="danger" onClick={() => finish(true)}>
                    {asking.kind === 'remove'
                      ? 'Remove and forget them'
                      : 'Disconnect and forget them'}
                  </Button>
                  <Button tone="danger" onClick={() => finish(false)}>
                    {asking.kind === 'remove' ? 'Remove, keep them' : 'Disconnect, keep them'}
                  </Button>
                </>
              ) : (
                <Button tone="danger" onClick={() => finish(false)}>
                  Yes, remove
                </Button>
              )}
              <Button onClick={() => setAsking(undefined)}>Cancel</Button>
            </>
          ) : (
            <Button onClick={() => void ask('remove')}>Remove</Button>
          )}
        </span>
      </div>
    </li>
  );
}
