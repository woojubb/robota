import { useCallback, useEffect, useRef, useState } from 'react';

import { Button, Notice, ViewFrame, errorText } from '../shell/ui.js';
import { ConnectorCard } from './ConnectorCard.js';
import { AddForm } from './AddForm.js';

import type { IPersonalApi } from '../shell/client.js';
import type {
  IConnectorView,
  IConnectorsListing,
  IDisconnectAnswer,
  IDisconnectView,
  TConnectorAuth,
} from '../../src/connectors/contract.js';

const REFRESH_MS = 3_000;
const LIST_TIMEOUT_MS = 15_000;
const DISCOVERY_TIMEOUT_MS = 75_000;

async function scopeRequest<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs = LIST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error('The case settings request took too long'));
          controller.abort();
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

/** What disconnecting did at the service, and in the library, in words the person can act on. */
function outcomeText(answer: IDisconnectAnswer, auth: TConnectorAuth): string {
  const forgotten =
    answer.forgotten === undefined || answer.forgotten === 0
      ? ''
      : ` ${answer.forgotten} ${answer.forgotten === 1 ? 'fact it had pulled was' : 'facts it had pulled were'} forgotten.`;
  return `${revocationText(answer.outcome, auth)}${forgotten}`;
}

function revocationText(outcome: IDisconnectView, auth: TConnectorAuth): string {
  switch (outcome.revocation) {
    case 'revoked':
      return 'Disconnected. The service confirmed it revoked the access.';
    case 'partial':
      return 'Disconnected. The service revoked part of the access; the rest ends when it expires.';
    case 'unsupported':
      return auth === 'token'
        ? 'Disconnected, and your agent deleted the token. The service keeps the token valid until you revoke it there.'
        : 'Disconnected here. The service offers no way to revoke, so the access ends when it expires.';
    case 'failed':
      return 'Disconnected here, but the service did not confirm the revocation; the access ends when it expires.';
    case 'not-attempted':
      return 'Disconnected. There was no access to revoke.';
  }
}

/**
 * The services the person connected: sign in once in this browser, see what the agent may do with
 * each, and disconnect. The page never holds a credential; it shows a fixed state word, and the
 * agent decides what a tool may do.
 */
export function ConnectorsView({ api }: { readonly api: IPersonalApi }): React.ReactElement {
  const [listing, setListing] = useState<IConnectorsListing | undefined>(undefined);
  // Why the list could not be loaded (cleared by the next load that works) and why the person's last
  // action was refused (kept until they act again, so a refusal is not wiped by the reload after it).
  const [error, setError] = useState<string | undefined>(undefined);
  const [scopeStartError, setScopeStartError] = useState<string | undefined>(undefined);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const [scopeReady, setScopeReady] = useState<ReadonlySet<string>>(new Set());
  const [initialFenceDone, setInitialFenceDone] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const requestNumber = useRef(0);
  const listPending = useRef(false);
  const listAbort = useRef<AbortController | undefined>(undefined);
  const appliedRequest = useRef(0);
  const scopeRevisions = useRef(new Map<string, number>());
  const viewRevisions = useRef(new Map<string, number>());
  const viewObservations = useRef(new Map<string, string>());
  const pendingViews = useRef(new Map<string, number>());
  const inventoryRevision = useRef(0);
  const inventoryPending = useRef(false);
  const scopeObservations = useRef(new Map<string, { key: string; serial: number }>());
  const displayedScopes = useRef(new Map<string, string>());
  const openingScopes = useRef(new Set<string>());
  const viewingConnectors = useRef(new Map<string, number>());
  const refreshingScopes = useRef(new Set<string>());
  const savingScopes = useRef(new Map<string, number>());
  const viewedAt = useRef(new Map<string, number>());
  const openedAt = useRef(new Map<string, number>());
  const refreshedAt = useRef(new Map<string, number>());
  const pendingErrors = useRef(new Map<string, string>());
  const scopeRecovery = useRef(
    new Map<
      string,
      {
        readonly fence: () => Promise<{ connector: IConnectorView }>;
        pending?: Promise<void>;
      }
    >(),
  );
  const [uncertainScopes, setUncertainScopes] = useState<ReadonlySet<string>>(new Set());
  const scopeKey = (connector: IConnectorView): string =>
    `${connector.caseActionRevision ?? ''}:${connector.caseActionScopeError === true}:${connector.caseActionTransition === true}:${connector.caseActionSigningIn === true}:${connector.caseActionChangePending === true}`;
  const readScope = async (id: string): Promise<IConnectorView> => {
    return (await scopeRequest((signal) => api.connectorCaseActionScope(id, signal))).connector;
  };
  const advanceScope = (id: string): void => {
    scopeRevisions.current.set(id, (scopeRevisions.current.get(id) ?? 0) + 1);
  };
  const advanceView = (id: string): void => {
    viewRevisions.current.set(id, (viewRevisions.current.get(id) ?? 0) + 1);
  };
  const withScope = (view: IConnectorView, scoped: IConnectorView): IConnectorView => {
    const {
      caseActionTools: _tools,
      caseActionRevision: _revision,
      caseActionScopeError: _error,
      caseActionTransition: _transition,
      caseActionSigningIn: _signingIn,
      caseActionChangePending: _pending,
      ...rest
    } = view;
    return {
      ...rest,
      ...(scoped.caseActionTools !== undefined && { caseActionTools: scoped.caseActionTools }),
      ...(scoped.caseActionRevision !== undefined && {
        caseActionRevision: scoped.caseActionRevision,
      }),
      ...(scoped.caseActionScopeError === true && { caseActionScopeError: true }),
      ...(scoped.caseActionTransition === true && { caseActionTransition: true }),
      ...(scoped.caseActionSigningIn === true && { caseActionSigningIn: true }),
      ...(scoped.caseActionChangePending === true && { caseActionChangePending: true }),
    };
  };
  const viewKey = (view: IConnectorView): string => {
    const {
      caseActionTools: _tools,
      caseActionRevision: _revision,
      caseActionScopeError: _error,
      caseActionTransition: _transition,
      caseActionSigningIn: _signingIn,
      caseActionChangePending: _pending,
      ...rest
    } = view;
    return JSON.stringify(rest);
  };
  const applyView = (connector: IConnectorView): void => {
    advanceView(connector.id);
    viewObservations.current.set(connector.id, viewKey(connector));
    setListing((current) =>
      current === undefined
        ? current
        : {
            ...current,
            connectors: current.connectors.map((item) =>
              item.id === connector.id ? withScope(connector, item) : item,
            ),
          },
    );
  };
  const replaceConnector = (connector: IConnectorView): void => {
    displayedScopes.current.set(connector.id, scopeKey(connector));
    setListing((current) =>
      current === undefined
        ? current
        : {
            ...current,
            connectors: current.connectors.map((item) => {
              if (item.id !== connector.id) return item;
              return withScope(item, connector);
            }),
          },
    );
  };
  const confirmScope = (id: string): void => {
    setUncertainScopes((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };
  const settleScope = async (
    id: string,
    initial: IConnectorView,
    observedAtStart: number,
    current: () => boolean,
    done: (connector: IConnectorView) => void,
  ): Promise<boolean> => {
    let candidate = initial;
    let observed = observedAtStart;
    for (;;) {
      const latest = scopeObservations.current.get(id);
      if (
        latest !== undefined &&
        latest.serial !== observed &&
        latest.key !== scopeKey(candidate)
      ) {
        observed = latest.serial;
        candidate = await readScope(id);
        continue;
      }
      if (!current()) return false;
      advanceScope(id);
      replaceConnector(candidate);
      done(candidate);
      return true;
    }
  };
  const reload = useCallback(async () => {
    if (listPending.current) return false;
    listPending.current = true;
    const request = ++requestNumber.current;
    const revisions = new Map(scopeRevisions.current);
    const views = new Map(viewRevisions.current);
    const inventoryAtStart = inventoryRevision.current;
    const controller = new AbortController();
    listAbort.current = controller;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const next = await Promise.race([
        api.connectors(controller.signal),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error('The connector list took too long to load'));
            controller.abort();
          }, LIST_TIMEOUT_MS);
        }),
      ]);
      if (request > appliedRequest.current) {
        appliedRequest.current = request;
        const preserve = new Set<string>();
        const preserveViews = new Set<string>();
        for (const item of next.connectors) {
          const view = viewKey(item);
          if (viewObservations.current.get(item.id) !== view) {
            viewObservations.current.set(item.id, view);
            if (pendingViews.current.has(item.id)) advanceView(item.id);
          }
          if (
            views.get(item.id) !== viewRevisions.current.get(item.id) ||
            pendingViews.current.has(item.id)
          )
            preserveViews.add(item.id);
          else advanceView(item.id);
          const key = scopeKey(item);
          const last = scopeObservations.current.get(item.id);
          if (last?.key !== key) {
            scopeObservations.current.set(item.id, { key, serial: (last?.serial ?? 0) + 1 });
          }
          const pending = scopeRecovery.current.has(item.id) || openingScopes.current.has(item.id);
          const error =
            item.caseActionScopeError === true
              ? `error:${item.caseActionRevision ?? ''}`
              : undefined;
          const newError =
            pending && error !== undefined && pendingErrors.current.get(item.id) !== error;
          if (
            revisions.get(item.id) !== scopeRevisions.current.get(item.id) ||
            (pending && !newError)
          ) {
            preserve.add(item.id);
          } else {
            if (newError) pendingErrors.current.set(item.id, error);
            if (!pending && error === undefined) pendingErrors.current.delete(item.id);
            if (newError)
              scopeRevisions.current.set(item.id, (scopeRevisions.current.get(item.id) ?? 0) + 1);
            displayedScopes.current.set(item.id, key);
          }
        }
        const inventoryChanged = inventoryAtStart !== inventoryRevision.current;
        if (!inventoryChanged) inventoryRevision.current += 1;
        setListing((current) =>
          current === undefined
            ? next
            : {
                ...next,
                connectors: next.connectors
                  .filter(
                    (item) =>
                      !inventoryChanged ||
                      current.connectors.some((previous) => previous.id === item.id),
                  )
                  .map((item) => {
                    const previous = current.connectors.find(
                      (candidate) => candidate.id === item.id,
                    );
                    if (previous === undefined) return item;
                    const view = preserveViews.has(item.id) ? previous : item;
                    return withScope(view, preserve.has(item.id) ? previous : item);
                  })
                  .concat(
                    inventoryChanged
                      ? current.connectors.filter(
                          (item) => !next.connectors.some((candidate) => candidate.id === item.id),
                        )
                      : [],
                  ),
              },
        );
        setError(undefined);
        return true;
      }
    } catch (caught) {
      if (request > appliedRequest.current) {
        appliedRequest.current = request;
        setError(errorText(caught));
      }
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      if (listAbort.current === controller) listAbort.current = undefined;
      listPending.current = false;
    }
    return false;
  }, [api]);
  const recoverScope = (id: string): Promise<void> => {
    const recovery = scopeRecovery.current.get(id);
    if (recovery === undefined) return Promise.resolve();
    if (recovery.pending !== undefined) return recovery.pending;
    const started = scopeRevisions.current.get(id);
    const observed = scopeObservations.current.get(id)?.serial ?? 0;
    const pending = Promise.resolve()
      .then(() => recovery.fence())
      .then(async ({ connector }) => {
        await settleScope(
          id,
          connector,
          observed,
          () =>
            scopeRecovery.current.get(id) === recovery &&
            scopeRevisions.current.get(id) === started,
          () => {
            scopeRecovery.current.delete(id);
            pendingErrors.current.delete(id);
            confirmScope(id);
          },
        );
      })
      .finally(() => {
        recovery.pending = undefined;
      });
    recovery.pending = pending;
    return pending;
  };
  const saveScope = async (
    id: string,
    work: () => Promise<{ connector: IConnectorView }>,
    fence: () => Promise<{ connector: IConnectorView }>,
  ): Promise<void> => {
    advanceScope(id);
    savingScopes.current.set(id, (savingScopes.current.get(id) ?? 0) + 1);
    const started = scopeRevisions.current.get(id);
    const observed = scopeObservations.current.get(id)?.serial ?? 0;
    try {
      const result = await work();
      const applied = await settleScope(
        id,
        result.connector,
        observed,
        () => scopeRevisions.current.get(id) === started,
        () => {
          scopeRecovery.current.delete(id);
          pendingErrors.current.delete(id);
          confirmScope(id);
        },
      );
      if (!applied) {
        scopeRecovery.current.set(id, { fence });
        setUncertainScopes((current) => new Set([...current, id]));
        void recoverScope(id).catch(() => undefined);
        return;
      }
    } catch (caught) {
      advanceScope(id);
      scopeRecovery.current.set(id, { fence });
      setUncertainScopes((current) => new Set([...current, id]));
      // A failed request can still arrive later. A conditional fence settles its revision without
      // changing a newer setting made by another page.
      void recoverScope(id).catch(() => undefined);
      throw caught;
    } finally {
      const count = (savingScopes.current.get(id) ?? 1) - 1;
      if (count === 0) savingScopes.current.delete(id);
      else savingScopes.current.set(id, count);
    }
  };
  useEffect(() => {
    let active = true;
    let ready = false;
    let starting = false;
    const refreshInventory = async (): Promise<void> => {
      if (inventoryPending.current) return;
      inventoryPending.current = true;
      const started = inventoryRevision.current;
      try {
        const result = await scopeRequest((signal) => api.connectorInventory(signal));
        if (!active || started !== inventoryRevision.current || !Array.isArray(result.connectors))
          return;
        inventoryRevision.current += 1;
        const ids = new Set(result.connectors.map((item) => item.id));
        setListing((current) =>
          current === undefined
            ? result
            : {
                callbackPath: result.callbackPath,
                connectors: [
                  ...current.connectors.filter((item) => ids.has(item.id)),
                  ...result.connectors.filter(
                    (item) => !current.connectors.some((known) => known.id === item.id),
                  ),
                ],
              },
        );
      } catch {
        // A discovery-independent retry follows on the next tick.
      } finally {
        inventoryPending.current = false;
      }
    };
    const tick = async (): Promise<void> => {
      if (!ready) {
        if (starting) return;
        starting = true;
        const observed = new Map(
          [...scopeObservations.current].map(([id, value]) => [id, value.serial]),
        );
        try {
          const result = await scopeRequest((signal) => api.fenceCaseActionRequests(signal));
          if (
            !Array.isArray(result.fenced) ||
            !result.fenced.every((id) => typeof id === 'string') ||
            !Array.isArray(result.connectors) ||
            typeof result.callbackPath !== 'string'
          ) {
            throw new Error('Case settings could not be confirmed');
          }
          if (!active) return;
          const conflicts = new Set<string>();
          for (const connector of result.connectors) {
            const last = scopeObservations.current.get(connector.id);
            if (
              last !== undefined &&
              last.serial !== (observed.get(connector.id) ?? 0) &&
              last.key !== scopeKey(connector)
            ) {
              conflicts.add(connector.id);
            } else if (last?.key !== scopeKey(connector)) {
              scopeObservations.current.set(connector.id, {
                key: scopeKey(connector),
                serial: (last?.serial ?? 0) + 1,
              });
            }
            if (!conflicts.has(connector.id)) {
              displayedScopes.current.set(connector.id, scopeKey(connector));
            }
            advanceScope(connector.id);
          }
          setListing((current) => ({
            callbackPath: result.callbackPath,
            connectors: [
              ...result.connectors.map((item) =>
                conflicts.has(item.id)
                  ? (current?.connectors.find((previous) => previous.id === item.id) ?? item)
                  : item,
              ),
              ...(current?.connectors.filter(
                (previous) => !result.connectors.some((item) => item.id === previous.id),
              ) ?? []),
            ],
          }));
          ready = true;
          setScopeStartError(undefined);
          setScopeReady(new Set(result.fenced.filter((id) => !conflicts.has(id))));
          setInitialFenceDone(true);
          void reload();
        } catch (caught) {
          if (active) setScopeStartError(errorText(caught));
          if (active) await reload();
        } finally {
          starting = false;
        }
        return;
      }
      if (active && ready) await reload();
    };
    void tick();
    const timer = setInterval(() => {
      setRetryTick((current) => current + 1);
      if (active && ready) void refreshInventory();
      void tick();
    }, REFRESH_MS);
    return () => {
      active = false;
      listAbort.current?.abort();
      clearInterval(timer);
    };
  }, [api, reload]);
  useEffect(() => {
    if (!initialFenceDone || listing === undefined) return;
    for (const item of listing.connectors) {
      if (
        viewedAt.current.get(item.id) !== retryTick &&
        (!viewingConnectors.current.has(item.id) ||
          viewingConnectors.current.get(item.id) !== (viewRevisions.current.get(item.id) ?? 0))
      ) {
        viewedAt.current.set(item.id, retryTick);
        const generation = viewRevisions.current.get(item.id) ?? 0;
        viewingConnectors.current.set(item.id, generation);
        const viewStarted = viewRevisions.current.get(item.id);
        void scopeRequest((signal) => api.connector(item.id, signal), DISCOVERY_TIMEOUT_MS)
          .then(({ connector }) => {
            if (pendingViews.current.has(item.id)) {
              const key = viewKey(connector);
              if (viewObservations.current.get(item.id) !== key) {
                viewObservations.current.set(item.id, key);
                advanceView(item.id);
              }
            } else if (viewStarted === viewRevisions.current.get(item.id)) {
              applyView(connector);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            if (viewingConnectors.current.get(item.id) === generation)
              viewingConnectors.current.delete(item.id);
          });
      }
      if (
        scopeReady.has(item.id) ||
        openingScopes.current.has(item.id) ||
        openedAt.current.get(item.id) === retryTick
      )
        continue;
      openedAt.current.set(item.id, retryTick);
      openingScopes.current.add(item.id);
      const revision = scopeRevisions.current.get(item.id);
      const observed = scopeObservations.current.get(item.id)?.serial ?? 0;
      void scopeRequest((signal) => api.openConnectorCaseActions(item.id, signal))
        .then(async ({ connector }) => {
          await settleScope(
            item.id,
            connector,
            observed,
            () => scopeRevisions.current.get(item.id) === revision,
            () => {
              pendingErrors.current.delete(item.id);
              setScopeReady((current) => new Set([...current, item.id]));
            },
          );
        })
        .catch(() => undefined)
        .finally(() => {
          openingScopes.current.delete(item.id);
        });
    }
  }, [api, initialFenceDone, listing, retryTick, scopeReady]);
  useEffect(() => {
    if (!initialFenceDone || listing === undefined) return;
    for (const item of listing.connectors) {
      if (
        !scopeReady.has(item.id) ||
        refreshingScopes.current.has(item.id) ||
        refreshedAt.current.get(item.id) === retryTick
      )
        continue;
      refreshedAt.current.set(item.id, retryTick);
      refreshingScopes.current.add(item.id);
      const revision = scopeRevisions.current.get(item.id);
      const observed = scopeObservations.current.get(item.id)?.serial ?? 0;
      void readScope(item.id)
        .then(async (connector) => {
          const key = scopeKey(connector);
          const last = scopeObservations.current.get(item.id);
          if (last?.key === key && displayedScopes.current.get(item.id) === key) return;
          const observe = (applied: IConnectorView): void => {
            const previous = scopeObservations.current.get(item.id);
            const appliedKey = scopeKey(applied);
            if (previous?.key !== appliedKey) {
              scopeObservations.current.set(item.id, {
                key: appliedKey,
                serial: (previous?.serial ?? 0) + 1,
              });
            }
          };
          if (scopeRecovery.current.has(item.id)) {
            const error =
              connector.caseActionScopeError === true
                ? `error:${connector.caseActionRevision ?? ''}`
                : undefined;
            if (error !== undefined && pendingErrors.current.get(item.id) !== error)
              await settleScope(
                item.id,
                connector,
                observed,
                () =>
                  scopeRevisions.current.get(item.id) === revision &&
                  scopeRecovery.current.has(item.id),
                (applied) => {
                  if (applied.caseActionScopeError === true)
                    pendingErrors.current.set(item.id, `error:${applied.caseActionRevision ?? ''}`);
                  observe(applied);
                },
              );
            return;
          }
          await settleScope(
            item.id,
            connector,
            observed,
            () => scopeRevisions.current.get(item.id) === revision,
            observe,
          );
        })
        .catch(() => undefined)
        .finally(() => {
          refreshingScopes.current.delete(item.id);
        });
    }
  }, [api, initialFenceDone, listing, retryTick, scopeReady]);
  const run = async (
    work: (current: () => boolean) => Promise<void>,
    id?: string,
  ): Promise<void> => {
    setRefusal(undefined);
    if (id !== undefined) {
      advanceView(id);
      pendingViews.current.set(id, (pendingViews.current.get(id) ?? 0) + 1);
    }
    const started = id === undefined ? undefined : viewRevisions.current.get(id);
    inventoryRevision.current += 1;
    try {
      await work(() => id === undefined || viewRevisions.current.get(id) === started);
    } catch (caught) {
      setRefusal(errorText(caught));
    } finally {
      if (id !== undefined) {
        if (viewRevisions.current.get(id) === started) advanceView(id);
        const count = (pendingViews.current.get(id) ?? 1) - 1;
        if (count === 0) {
          pendingViews.current.delete(id);
          setRetryTick((value) => value + 1);
        } else pendingViews.current.set(id, count);
      }
      inventoryRevision.current += 1;
    }
    await reload();
  };
  const redirectUri = `${window.location.origin}${listing?.callbackPath ?? '/connector-callback'}`;
  return (
    <ViewFrame
      title="Connectors"
      actions={!adding && <Button onClick={() => setAdding(true)}>Add a connector</Button>}
    >
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {scopeStartError !== undefined && <Notice tone="error">{scopeStartError}</Notice>}
      {refusal !== undefined && <Notice tone="error">{refusal}</Notice>}
      {message !== undefined && <Notice>{message}</Notice>}
      {adding && (
        <AddForm
          redirectUri={redirectUri}
          search={(query) => api.connectorCatalog(query)}
          onCancel={() => setAdding(false)}
          onAdd={(input) =>
            run(async () => {
              await api.addConnector(input);
              setAdding(false);
            })
          }
        />
      )}
      {listing !== undefined && listing.connectors.length === 0 && !adding && (
        <Notice>
          Nothing connected yet. Add a service such as your mail, calendar or notes; you sign in
          once, and your agent can then read it for you. Anything it would change or send waits for
          your approval.
        </Notice>
      )}
      <ul className="flex max-w-3xl flex-col gap-3 p-4">
        {(listing?.connectors ?? []).map((connector) => (
          <ConnectorCard
            key={connector.id}
            connector={connector}
            unavailable={uncertainScopes.has(connector.id)}
            scopeReady={scopeReady.has(connector.id)}
            scopeSupported={initialFenceDone}
            onRetry={() =>
              void run(async (current) => {
                const { connector: checked } = await scopeRequest(
                  (signal) => api.connector(connector.id, signal, true),
                  DISCOVERY_TIMEOUT_MS,
                );
                if (current()) applyView(checked);
              }, connector.id)
            }
            onConnect={(typed) =>
              void run(async (current) => {
                setMessage(undefined);
                // Only an OAuth sign-in comes back to this page, so only it sends the page's address.
                const { status } = await api.connectConnector(connector.id, {
                  ...((connector.auth ?? 'oauth') === 'oauth' && {
                    origin: window.location.origin,
                  }),
                  ...typed,
                });
                // Opened for the person in this browser; the link on the card does the same if a
                // pop-up blocker stops it.
                if (status.authorizationUrl !== undefined) {
                  window.open(status.authorizationUrl, '_blank', 'noopener,noreferrer');
                }
                if (current())
                  setListing((listing) =>
                    listing === undefined
                      ? listing
                      : {
                          ...listing,
                          connectors: listing.connectors.map((item) =>
                            item.id === connector.id ? { ...item, status } : item,
                          ),
                        },
                  );
              }, connector.id)
            }
            onDisconnect={(forget) =>
              void run(async (current) => {
                setMessage(
                  outcomeText(
                    await api.disconnectConnector(connector.id, forget),
                    connector.auth ?? 'oauth',
                  ),
                );
                if (current())
                  setListing((listing) =>
                    listing === undefined
                      ? listing
                      : {
                          ...listing,
                          connectors: listing.connectors.map((item) =>
                            item.id === connector.id
                              ? { ...item, status: { state: 'not-connected' }, tools: undefined }
                              : item,
                          ),
                        },
                  );
              }, connector.id)
            }
            onReplaceToken={(token) =>
              void run(async (current) => {
                setMessage(undefined);
                const answer = await api.replaceConnectorToken(connector.id, token);
                if (answer.replaced) {
                  setMessage(
                    'The new token works and is now used. Choose again which tools case requests may use.',
                  );
                } else {
                  setRefusal(
                    answer.reason === 'unreachable'
                      ? 'Your agent could not reach the service to try the new token; it still uses the token it had.'
                      : 'The service refused the new token. Your agent still uses the token it had.',
                  );
                }
                // A refused replacement leaves the card as it was: the old token still works.
                if (answer.replaced && current())
                  setListing((listing) =>
                    listing === undefined
                      ? listing
                      : {
                          ...listing,
                          connectors: listing.connectors.map((item) =>
                            item.id === connector.id ? { ...item, status: answer.status } : item,
                          ),
                        },
                  );
              }, connector.id)
            }
            onRemove={(forget) =>
              void run(async () => {
                setMessage(
                  outcomeText(
                    await api.removeConnector(connector.id, forget),
                    connector.auth ?? 'oauth',
                  ),
                );
                setListing((current) =>
                  current === undefined
                    ? current
                    : {
                        ...current,
                        connectors: current.connectors.filter((item) => item.id !== connector.id),
                      },
                );
              }, connector.id)
            }
            pulledCount={async () => (await api.connectorPulled(connector.id)).count}
            onSync={(everyMinutes) =>
              void run(async (current) => {
                const result = await api.setConnectorSync(connector.id, everyMinutes);
                if (current()) applyView(result.connector);
              }, connector.id)
            }
            onRunSync={() =>
              void run(async () => {
                if (connector.sync === undefined) return;
                await api.goalAction(connector.sync.goalId, 'run');
                setMessage(
                  'Queued. The check starts shortly; its report comes to your Feed if it has something to tell.',
                );
              }, connector.id)
            }
            onSaveAttention={async (text) => {
              // The editor shows the refusal beside its own buttons, so it is not a refusal of the page.
              advanceView(connector.id);
              pendingViews.current.set(
                connector.id,
                (pendingViews.current.get(connector.id) ?? 0) + 1,
              );
              const started = viewRevisions.current.get(connector.id);
              inventoryRevision.current += 1;
              try {
                const result = await api.setConnectorAttention(connector.id, text);
                if (viewRevisions.current.get(connector.id) === started)
                  applyView(result.connector);
              } finally {
                if (viewRevisions.current.get(connector.id) === started) advanceView(connector.id);
                const count = (pendingViews.current.get(connector.id) ?? 1) - 1;
                if (count === 0) {
                  pendingViews.current.delete(connector.id);
                  setRetryTick((value) => value + 1);
                } else pendingViews.current.set(connector.id, count);
                inventoryRevision.current += 1;
                await reload();
              }
            }}
            onCaseAction={async (tool, allowed) => {
              await saveScope(
                connector.id,
                () =>
                  scopeRequest(
                    (signal) =>
                      api.setConnectorCaseAction(
                        connector.id,
                        tool,
                        allowed,
                        connector.caseActionRevision!,
                        signal,
                      ),
                    allowed ? DISCOVERY_TIMEOUT_MS : LIST_TIMEOUT_MS,
                  ),
                () =>
                  scopeRequest((signal) =>
                    api.fenceConnectorCaseActions(
                      connector.id,
                      connector.caseActionRevision!,
                      signal,
                    ),
                  ),
              );
            }}
            onResetCaseActions={async () => {
              await saveScope(
                connector.id,
                () =>
                  scopeRequest((signal) =>
                    api.resetConnectorCaseActions(
                      connector.id,
                      connector.caseActionRevision!,
                      signal,
                    ),
                  ),
                () =>
                  scopeRequest((signal) =>
                    api.fenceConnectorCaseActions(
                      connector.id,
                      connector.caseActionRevision!,
                      signal,
                    ),
                  ),
              );
            }}
            onRefreshCaseActions={() => recoverScope(connector.id)}
            onCancelPendingCaseAction={async () => {
              const fence = () =>
                scopeRequest((signal) =>
                  api.fenceConnectorCaseActions(
                    connector.id,
                    connector.caseActionRevision!,
                    signal,
                  ),
                );
              await saveScope(connector.id, fence, fence);
            }}
            onDecide={(tool, decision) =>
              void run(async (current) => {
                const result = await api.decideConnectorTool(connector.id, tool, decision);
                if (current()) applyView(result.connector);
                if (
                  !openingScopes.current.has(connector.id) &&
                  !savingScopes.current.has(connector.id) &&
                  !scopeRecovery.current.has(connector.id)
                ) {
                  const started = scopeRevisions.current.get(connector.id);
                  const observed = scopeObservations.current.get(connector.id)?.serial ?? 0;
                  try {
                    const scope = await readScope(connector.id);
                    await settleScope(
                      connector.id,
                      scope,
                      observed,
                      () =>
                        scopeRevisions.current.get(connector.id) === started &&
                        !savingScopes.current.has(connector.id) &&
                        !openingScopes.current.has(connector.id),
                      () => undefined,
                    );
                  } catch {
                    // The independent scope refresh will retry.
                  }
                }
              }, connector.id)
            }
          />
        ))}
      </ul>
    </ViewFrame>
  );
}
