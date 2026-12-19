/** The form that adds a service, with the suggestions it may be filled from. */
import { useRef, useState } from 'react';

import { Button, Notice, errorText, inputClass } from '../shell/ui.js';

import type {
  IConnectorCatalogView,
  TConnectorAuth,
  TConnectorKind,
} from '../../src/connectors/contract.js';

/** What the long-lasting sign-in choice asks of a service that ends sign-ins after about an hour. */
const LONG_LASTING: Readonly<Record<string, string>> = {
  access_type: 'offline',
  prompt: 'consent',
};

const KINDS: readonly TConnectorKind[] = ['mail', 'calendar', 'files', 'chat', 'notes', 'other'];

const AUTH_CHOICES: readonly { readonly value: TConnectorAuth; readonly label: string }[] = [
  { value: 'oauth', label: 'Sign in on the service’s own page' },
  { value: 'token', label: 'Paste a token or API key' },
  { value: 'none', label: 'No sign-in needed' },
];

export function AddForm({
  redirectUri,
  search,
  onAdd,
  onCancel,
}: {
  readonly redirectUri: string;
  readonly search: (query: string) => Promise<IConnectorCatalogView>;
  readonly onAdd: (input: {
    title: string;
    kind: TConnectorKind;
    endpoint: string;
    auth?: TConnectorAuth;
    tokenHeader?: string;
    clientId?: string;
    scopes?: readonly string[];
    authorizationParams?: Readonly<Record<string, string>>;
  }) => Promise<void>;
  readonly onCancel: () => void;
}): React.ReactElement {
  // Suggestions are values to fill in below; nothing is added until the person presses Add.
  const [query, setQuery] = useState('');
  // What was found, and for which words: an answer that arrives after a newer search is dropped.
  const [found, setFound] = useState<
    { readonly view: IConnectorCatalogView; readonly query: string } | undefined
  >(undefined);
  const [searchError, setSearchError] = useState<string | undefined>(undefined);
  const newest = useRef(0);
  const runSearch = async (): Promise<void> => {
    newest.current += 1;
    const mine = newest.current;
    const asked = query;
    setSearchError(undefined);
    try {
      const view = await search(asked);
      if (mine === newest.current) setFound({ view, query: asked });
    } catch (caught) {
      if (mine !== newest.current) return;
      setFound(undefined);
      setSearchError(errorText(caught));
    }
  };
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<TConnectorKind>('mail');
  const [endpoint, setEndpoint] = useState('');
  const [auth, setAuth] = useState<TConnectorAuth>('oauth');
  const [tokenHeader, setTokenHeader] = useState('');
  const [clientId, setClientId] = useState('');
  const [scopes, setScopes] = useState('');
  const [stayIn, setStayIn] = useState(false);
  // Sign-in options a suggestion brought that the checkbox does not stand for; shown, never hidden.
  const [suggestedParams, setSuggestedParams] = useState<
    Readonly<Record<string, string>> | undefined
  >(undefined);
  return (
    <form
      aria-label="Add a connector"
      className="flex max-w-xl flex-col gap-3 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const words = scopes.split(/\s+/u).filter((word) => word !== '');
        // What belongs to another way of signing in is left out, so a field the person filled and then
        // hid by changing the choice is never sent.
        const oauth = auth === 'oauth';
        void onAdd({
          title,
          kind,
          endpoint,
          ...(!oauth && { auth }),
          ...(auth === 'token' && tokenHeader.trim() !== '' && { tokenHeader: tokenHeader.trim() }),
          ...(oauth && clientId.trim() !== '' && { clientId: clientId.trim() }),
          ...(oauth && words.length > 0 && { scopes: words }),
          ...(oauth &&
            (stayIn || suggestedParams !== undefined) && {
              // What the note says the suggestion asks for always wins; the long-lasting box only adds the
              // pair keys the suggestion does not set.
              authorizationParams: { ...(stayIn && LONG_LASTING), ...suggestedParams },
            }),
        });
      }}
    >
      <section aria-label="Find a service" className="flex flex-col gap-2">
        <div className="flex gap-2">
          <input
            aria-label="Search for a service"
            placeholder="Search for a service to connect"
            className={`${inputClass} flex-1`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Enter searches; it must not submit the form below and add something.
              if (event.key === 'Enter') {
                event.preventDefault();
                void runSearch();
              }
            }}
          />
          <Button onClick={() => void runSearch()}>Search</Button>
        </div>
        {searchError !== undefined && <Notice tone="error">{searchError}</Notice>}
        {found?.view.registry === 'unreachable' && (
          <p className="text-[12.5px] text-muted-foreground">
            The public registry could not be reached, so only your own list is shown.
          </p>
        )}
        {found !== undefined && found.view.entries.length === 0 && (
          <p className="text-[12.5px] text-muted-foreground">
            Nothing found. You can still type the service’s address below.
          </p>
        )}
        {found !== undefined && found.view.entries.length > 0 && (
          <>
            <p className="text-[12.5px] font-medium">
              {found.query === '' ? 'Suggestions' : `Results for “${found.query}”`}
            </p>
            <p className="text-[12.5px] text-muted-foreground">
              Anyone can list a service in the registry: check that you trust one before you add it.
              Choosing one only fills in the form below.
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {found.view.entries.map((entry) => (
                <li key={entry.endpoint} className="flex items-center gap-2 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{entry.title}</p>
                    {entry.description !== undefined && (
                      <p className="truncate text-[12px] text-muted-foreground">
                        {entry.description}
                      </p>
                    )}
                    <p className="truncate text-[12px] text-muted-foreground">
                      {new URL(entry.endpoint).hostname} ·{' '}
                      {AUTH_CHOICES.find((choice) => choice.value === entry.auth)?.label} ·{' '}
                      {entry.source === 'file' ? 'your list' : 'public registry'}
                    </p>
                  </div>
                  <Button
                    onClick={() => {
                      setTitle(entry.title);
                      setKind(entry.kind);
                      setEndpoint(entry.endpoint);
                      setAuth(entry.auth);
                      setTokenHeader(entry.tokenHeader ?? '');
                      setClientId(entry.oauth?.clientId ?? '');
                      setScopes((entry.oauth?.scopes ?? []).join(' '));
                      const params = entry.oauth?.authorizationParams;
                      const longLasting =
                        params !== undefined &&
                        Object.keys(params).length === 2 &&
                        params['access_type'] === 'offline' &&
                        params['prompt'] === 'consent';
                      setStayIn(longLasting);
                      setSuggestedParams(longLasting ? undefined : params);
                    }}
                  >
                    Use
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <label className="flex flex-col gap-1 text-[13px]">
        Name
        <input
          className={inputClass}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />
      </label>
      <label className="flex flex-col gap-1 text-[13px]">
        What it is
        <select
          className={inputClass}
          value={kind}
          onChange={(event) => setKind(event.target.value as TConnectorKind)}
        >
          {KINDS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-[13px]">
        Address of the service
        <input
          className={inputClass}
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          placeholder="https://…"
          required
        />
      </label>
      <label className="flex flex-col gap-1 text-[13px]">
        How it signs you in
        <select
          className={inputClass}
          value={auth}
          onChange={(event) => setAuth(event.target.value as TConnectorAuth)}
        >
          {AUTH_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      {auth === 'token' && (
        <label className="flex flex-col gap-1 text-[13px]">
          Header the token goes in (optional)
          <input
            className={inputClass}
            value={tokenHeader}
            onChange={(e) => setTokenHeader(e.target.value)}
            placeholder="Authorization, as a bearer token, when left empty"
          />
          <span className="text-[12.5px] text-muted-foreground">
            You paste the token itself on the card after adding, not here.
          </span>
        </label>
      )}
      {auth === 'oauth' && (
        <>
          <label className="flex flex-col gap-1 text-[13px]">
            Client id you registered (optional)
            <input
              className={inputClass}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-[13px]">
            Scopes to ask for, separated by spaces (optional)
            <input
              className={inputClass}
              value={scopes}
              onChange={(e) => setScopes(e.target.value)}
            />
          </label>
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              className="mt-1"
              checked={stayIn}
              onChange={(event) => setStayIn(event.target.checked)}
            />
            <span>
              Ask the service for a long-lasting sign-in
              <span className="block text-[12.5px] text-muted-foreground">
                Some services end a sign-in after about an hour unless you ask for this when you
                sign in. It asks you to agree again.
              </span>
            </span>
          </label>
          {suggestedParams !== undefined && (
            <p className="text-[12.5px] text-muted-foreground">
              This suggestion also asks the service for:{' '}
              <span className="font-mono">
                {Object.entries(suggestedParams)
                  .map(([name, value]) => `${name}=${value}`)
                  .join(', ')}
              </span>
            </p>
          )}
          <p className="text-[12.5px] text-muted-foreground">
            If the service needs a client you registered yourself, register this redirect address
            with it:
            <br />
            <span className="break-all font-mono">{redirectUri}</span>
          </p>
        </>
      )}
      <div className="flex gap-2">
        <Button type="submit" tone="primary">
          Add
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
