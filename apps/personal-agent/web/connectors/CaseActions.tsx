/** Which of a service's tools case requests may propose, and how to change that. */
import { useRef, useState } from 'react';

import { Button, errorText } from '../shell/ui.js';

import type { IConnectorView } from '../../src/connectors/contract.js';

/** Give every tool name an unambiguous spelling, including spaces and non-ASCII characters. */
function visibleToolName(name: string): string {
  return name.replace(/[^!-~]|\\/gu, (character) =>
    character === '\\' ? '\\\\' : `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

export function CaseActions({
  connector,
  unavailable,
  ready,
  supported,
  onChange,
  onReset,
  onRefresh,
  onFinishDisconnect,
  onCancelPending,
}: {
  readonly connector: IConnectorView;
  readonly unavailable: boolean;
  readonly ready: boolean;
  readonly supported: boolean;
  readonly onChange: (tool: string, allowed: boolean) => Promise<void>;
  readonly onReset: () => Promise<void>;
  readonly onRefresh: () => Promise<void>;
  readonly onFinishDisconnect: () => void;
  readonly onCancelPending: () => Promise<void>;
}): React.ReactElement | null {
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(new Map<symbol, 'allow' | 'revoke' | 'cancel' | 'other'>());
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const signingIn = connector.caseActionSigningIn === true;
  if (
    !supported ||
    connector.caseActionTools === undefined ||
    (connector.caseActionRevision === undefined &&
      connector.caseActionScopeError !== true &&
      !signingIn)
  )
    return null;

  const identity = `${connector.title} (${connector.id})`;
  const allowed = connector.caseActionTools;
  const writable = (connector.tools ?? []).filter((tool) => tool.access === 'write');
  const names = [...new Set([...writable.map((tool) => tool.name), ...allowed])];
  const change = async (
    work: () => Promise<void>,
    kind: 'allow' | 'revoke' | 'cancel' | 'other',
  ): Promise<void> => {
    if (
      inFlight.current.size > 0 &&
      !(
        (kind === 'revoke' || kind === 'cancel') &&
        [...inFlight.current.values()].every((entry) => entry === 'allow')
      )
    )
      return;
    const token = Symbol();
    inFlight.current.set(token, kind);
    setSaving(true);
    setRefusal(undefined);
    try {
      await work();
    } catch (caught) {
      setRefusal(errorText(caught));
    } finally {
      inFlight.current.delete(token);
      setSaving(inFlight.current.size > 0);
    }
  };
  return (
    <section
      aria-label={`Case requests for ${identity}`}
      className="mt-3 border-t border-border pt-2"
    >
      <h3 className="text-[13px] font-semibold">Case requests</h3>
      <p className="text-[12px] text-muted-foreground">
        A case you connect to this service can request these tools after your next answer. You must
        approve each action separately. Reconnecting clears these choices; select them again after
        sign-in.
      </p>
      {!ready && !signingIn && connector.caseActionChangePending !== true && (
        <p className="mt-1 text-[12.5px] text-destructive">
          Case settings are not confirmed yet. Reset any unreadable settings and wait for this page
          to reconnect.
        </p>
      )}
      {unavailable && (
        <div className="mt-1">
          <p role="alert" className="text-[12.5px] text-destructive">
            The change could not be confirmed. Retry to settle it before changing these settings.
          </p>
          <Button
            disabled={saving}
            label={`Settle case request settings for ${identity}`}
            onClick={() => void change(onRefresh, 'other')}
          >
            Settle settings
          </Button>
        </div>
      )}
      {connector.caseActionChangePending === true && (
        <div className="mt-1">
          <p className="text-[12.5px] text-muted-foreground">
            A new choice is being confirmed. You can remove an existing choice or cancel the pending
            change.
          </p>
          <Button
            disabled={saving && ![...inFlight.current.values()].every((entry) => entry === 'allow')}
            label={`Cancel pending choice for ${identity}`}
            onClick={() => void change(onCancelPending, 'cancel')}
          >
            Cancel pending choice
          </Button>
        </div>
      )}
      {signingIn ? (
        <p className="mt-1 text-[12px] text-muted-foreground">
          Sign-in is in progress. Select tools here once it finishes.
        </p>
      ) : connector.caseActionScopeError === true ? (
        <div className="mt-2">
          {connector.caseActionTransition === true && (
            <div>
              <p className="text-[12.5px] text-destructive">
                A connection change has not finished. If it was interrupted, disconnect again before
                using case settings. If this still fails, stop every agent using the state folder
                and follow the case-request recovery instructions in the Personal Agent guide.
              </p>
              <Button label={`Finish disconnecting ${identity}`} onClick={onFinishDisconnect}>
                Finish disconnect
              </Button>
            </div>
          )}
          <p className="text-[12.5px] text-destructive">
            These settings could not be confirmed. Resetting removes all allowed tools for this
            connector.
          </p>
          <Button
            disabled={saving || connector.caseActionRevision === undefined}
            label={`Reset case request settings for ${identity}`}
            onClick={() => void change(onReset, 'other')}
          >
            Reset case request settings
          </Button>
        </div>
      ) : names.length === 0 ? (
        <p className="mt-1 text-[12px] text-muted-foreground">
          {connector.status.state === 'connected'
            ? 'There are no writable tools to select.'
            : connector.status.state === 'checking'
              ? 'Checking which tools can be selected.'
              : 'Connect this service to select writable tools.'}
        </p>
      ) : (
        <ul className="mt-1 space-y-1">
          {names.map((name) => {
            const checked = allowed.includes(name);
            const label = visibleToolName(name);
            const mayAllow =
              connector.status.state === 'connected' && writable.some((tool) => tool.name === name);
            const mayInterrupt =
              checked &&
              saving &&
              [...inFlight.current.values()].every((entry) => entry === 'allow');
            return (
              <li key={name}>
                <label className="flex items-center gap-2 text-[12.5px]">
                  <input
                    type="checkbox"
                    aria-label={`Allow ${label} for case requests on ${identity}`}
                    checked={checked}
                    disabled={
                      (saving && !mayInterrupt) ||
                      unavailable ||
                      (!ready && !(connector.caseActionChangePending === true && checked)) ||
                      (!checked && (!mayAllow || connector.caseActionChangePending === true))
                    }
                    onChange={(event) => {
                      const next = event.target.checked;
                      void change(() => onChange(name, next), next ? 'allow' : 'revoke');
                    }}
                  />
                  <span className="break-all font-mono">{label}</span>
                  {!mayAllow && (
                    <span className="text-muted-foreground">
                      — unavailable; you can remove access
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {refusal !== undefined && (
        <p role="alert" className="mt-1 text-[12.5px] text-destructive">
          {refusal}
        </p>
      )}
    </section>
  );
}
