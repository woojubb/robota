/** Personal remote services: discovery, exact tool grants and disconnection. */
import { useEffect, useRef, useState, type FormEvent } from 'react';

import type { IConnectionView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { failureOf, type TFailure } from '../app/client';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/connections';
import { Button, TextField } from '../ui';
import { BrowserSignIn, SignInResult, signInReturn } from './OAuth';

import './connections.css';

const NAME = /^[a-z][a-z0-9-]{0,31}$/u;
const PUBLIC_SERVERS = [
  { name: 'deepwiki', label: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp' },
  { name: 'cloudflare-docs', label: 'Cloudflare Docs', url: 'https://docs.mcp.cloudflare.com/mcp' },
] as const;

/** Leave the network and the connection catalog alone until this setting is opened. */
export function ConnectionsSetting() {
  const t = useWords(words);
  const [open, setOpen] = useState(() => signInReturn() !== undefined);
  return open ? (
    <Connections />
  ) : (
    <section className="connections">
      <h2>{t.title}</h2>
      <p className="connections-intro">{t.intro}</p>
      <Button onClick={() => setOpen(true)}>{t.manage}</Button>
    </section>
  );
}

function validUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

export function Connections() {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const [connections, setConnections] = useState<IConnectionView[]>();
  const [loadError, setLoadError] = useState<TFailure>();
  const [revision, setRevision] = useState(0);
  const listUnderWay = useRef(false);
  const [issues, setIssues] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [useToken, setUseToken] = useState(false);
  const [token, setToken] = useState('');
  const [wrong, setWrong] = useState<'name' | 'url'>();
  const [notice, setNotice] = useState('');
  const { busy, problem, attempt, forget } = useAttempt();

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    listUnderWay.current = true;
    setLoadError(undefined);
    void desk.call('GET /connections', { signal: controller.signal }).then(
      ({ connections: found }) => {
        if (!active) return;
        listUnderWay.current = false;
        setConnections(found);
      },
      (error: unknown) => {
        if (!active) return;
        listUnderWay.current = false;
        const code = failureOf(error);
        setLoadError(code);
        if (code === 'signed_out') desk.signedOut();
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [desk.call, desk.person, desk.signedOut, revision]);

  /** A list asked for before the change may come without it, so one under way is asked for again. */
  function change(
    next: (old: IConnectionView[] | undefined) => IConnectionView[] | undefined,
  ): void {
    setConnections(next);
    if (listUnderWay.current) setRevision((value) => value + 1);
  }

  async function add(event: FormEvent): Promise<void> {
    event.preventDefault();
    setNotice('');
    forget();
    const named = name.trim();
    const address = url.trim();
    if (!NAME.test(named)) return setWrong('name');
    if (!issues && !validUrl(address)) return setWrong('url');
    setWrong(undefined);
    setToken('');
    const found = await attempt(() =>
      desk.call('POST /connections', { body: issues
        ? { name: named, method: 'github-issues', token }
        : { name: named, url: address, ...(useToken ? { token } : {}) },
      }),
    );
    if (!found) {
      setRevision((value) => value + 1);
      return;
    }
    change((old) => [
      ...(old ?? []).filter((connection) => connection.id !== found.connection.id),
      found.connection,
    ]);
    setIssues(false);
    setName('');
    setUrl('');
    setUseToken(false);
  }

  function updated(connection: IConnectionView, previousId = connection.id): void {
    change((old) => old?.map((item) => (item.id === previousId ? connection : item)));
  }

  function removed(id: string, notice: string): void {
    change((old) => old?.filter((item) => item.id !== id));
    setNotice(notice);
  }

  const addProblem = problem
    ? fill(t.failure, {
        why: explain(problem, {
          unavailable: t.cannotCheck,
          sign_in_required: issues ? t.issuesDenied : t.signInRequired,
          full: t.full,
        }),
      })
    : undefined;

  return (
    <section className="connections" aria-label={t.title}>
      <h2>{t.title}</h2>
      <p className="connections-intro">{t.intro}</p>
      <SignInResult refresh={() => setRevision((value) => value + 1)} />
      <form className="connections-add" noValidate onSubmit={(event) => void add(event)}>
        <Button kind="quiet" disabled={busy} onClick={() => {
          setIssues(!issues);
          setName(issues ? '' : 'issues');
          setUrl('');
          setToken('');
          setUseToken(false);
          setWrong(undefined);
          setNotice('');
          forget();
        }}>
          {issues ? t.useMcp : t.useIssues}
        </Button>
        {issues ? <p className="connection-note">{t.issuesNote}</p> : <fieldset className="connections-suggestions">
          <legend>{t.suggestions}</legend>
          <p className="connection-note">{t.suggestionsNote}</p>
          <div className="connections-suggestion-list">
            {PUBLIC_SERVERS.map((server) => (
              <Button
                key={server.name}
                kind="quiet"
                disabled={busy}
                onClick={() => {
                  setToken('');
                  setUseToken(false);
                  setName(server.name);
                  setUrl(server.url);
                  setWrong(undefined);
                  setNotice('');
                  forget();
                }}
              >
                {fill(t.useSuggestion, { service: server.label })}
              </Button>
            ))}
          </div>
        </fieldset>}
        <TextField
          label={t.name}
          note={t.nameNote}
          value={name}
          maxLength={32}
          autoComplete="off"
          onChange={(event) => {
            setName(event.target.value);
            setWrong(undefined);
          }}
          {...(wrong === 'name' ? { wrong: t.invalidName } : {})}
        />
        {issues ? null : <>
        <TextField
          label={t.url}
          note={t.urlNote}
          type="url"
          value={url}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setToken('');
            setUrl(event.target.value);
            setWrong(undefined);
          }}
          {...(wrong === 'url' ? { wrong: t.invalidUrl } : {})}
        />
        <label className="connection-tool">
          <input type="checkbox" checked={useToken} onChange={(event) => {
            setUseToken(event.target.checked);
            if (!event.target.checked) setToken('');
          }} />
          <span>{t.useToken}</span>
        </label>
        </>}
        {issues || useToken ? <TextField
          label={t.token}
          note={t.tokenNote}
          type="password"
          value={token}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setToken(event.target.value)}
        /> : null}
        <div className="actions">
          <Button kind="main" type="submit" disabled={busy || ((issues || useToken) && token.length === 0)}>
            {busy ? t.checking : issues ? t.checkIssues : t.check}
          </Button>
        </div>
        {!issues && !useToken ? <BrowserSignIn
          key={JSON.stringify([name, url])}
          name={name.trim()}
          url={url.trim()}
          disabled={busy || !NAME.test(name.trim()) || !validUrl(url.trim())}
        /> : null}
        <Problem text={addProblem} />
      </form>
      <Problem text={loadError ? `${t.loadFailed} ${explain(loadError)}` : undefined} />
      {loadError ? (
        <Button onClick={() => setRevision((value) => value + 1)}>{t.retry}</Button>
      ) : null}
      {notice ? <p className="connections-notice" role="status">{notice}</p> : null}
      {connections === undefined && !loadError ? <p role="status">{t.loading}</p> : null}
      {connections?.length === 0 ? <p className="connections-empty">{t.empty}</p> : null}
      {connections && connections.length > 0 ? (
        <div className="connections-list">
          {connections.map((connection) => (
            <Connection
              key={connection.id}
              connection={connection}
              onUpdated={updated}
              onRemoved={removed}
              onRefresh={() => setRevision((value) => value + 1)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Connection({
  connection,
  onUpdated,
  onRemoved,
  onRefresh,
}: {
  connection: IConnectionView;
  onUpdated: (connection: IConnectionView, previousId?: string) => void;
  onRemoved: (id: string, notice: string) => void;
  onRefresh: () => void;
}) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt, forget } = useAttempt();
  /** The selection while it differs from what is saved; the saved list is read from the connection. */
  const [unsaved, setUnsaved] = useState<string[]>();
  const [saved, setSaved] = useState(false);
  const [replacement, setReplacement] = useState('');
  const enabled = unsaved ?? connection.enabledTools;

  const current = new Set(connection.enabledTools);
  const selected = new Set(enabled);
  const changed = current.size !== selected.size || [...current].some((name) => !selected.has(name));
  const host = new URL(connection.url).host;
  const issues = connection.method === 'github-issues';
  const oauth = connection.authentication === 'oauth';
  const rejectedToken = connection.authentication === 'token' && connection.needsSignIn;
  const method = issues ? t.issuesMethod : oauth ? t.oauthMethod
    : connection.authentication === 'token' ? t.tokenMethod : t.method;

  function toggle(name: string): void {
    setUnsaved((old = connection.enabledTools) =>
      old.includes(name) ? old.filter((item) => item !== name) : [...old, name],
    );
    setSaved(false);
    forget();
  }

  async function save(): Promise<void> {
    const allowed = connection.tools
      .map((tool) => tool.name)
      .filter((name) => selected.has(name));
    const answer = await attempt(() =>
      desk.call('PATCH /connections/:id', {
        params: [connection.id],
        body: { enabledTools: allowed },
      }),
    );
    if (!answer) {
      onRefresh();
      return;
    }
    onUpdated(answer.connection);
    setUnsaved(undefined);
    setSaved(true);
  }

  async function disconnect(): Promise<void> {
    const answer = await attempt(() =>
      desk.call('DELETE /connections/:id', { params: [connection.id] }),
    );
    if (!answer) return onRefresh();
    const notice = connection.authentication === 'oauth'
      ? answer.remoteRevocation === 'confirmed' ? t.revoked
        : answer.remoteRevocation === 'unsupported' ? t.revokeUnsupported : t.revokeUnconfirmed
      : connection.authentication === 'token' ? t.tokenRemoved : t.removed;
    onRemoved(connection.id, notice);
  }

  async function replaceToken(): Promise<void> {
    setReplacement('');
    const answer = await attempt(() => desk.call('PUT /connections/:id/token', {
      params: [connection.id], body: { token: replacement },
    }));
    if (!answer) {
      onRefresh();
      return;
    }
    onUpdated(answer.connection, connection.id);
  }

  return (
    <article className="pd-panel connection-card card" aria-label={connection.name}>
      <div className="connection-heading">
        <div>
          <h3>{connection.name}</h3>
          <p className="connection-method">{method}</p>
        </div>
        {!rejectedToken ? <span className="connection-state">
          {connection.state === 'responded' ? t.responded : t.discovered}
        </span> : null}
      </div>
      <p className="connection-destination">{fill(t.destination, { host })}</p>
      <p className="connection-destination">{fill(t.server, { server: connection.server })}</p>
      {oauth ? <>
        <p className="connection-note">{fill(t.oauthIssuer, { issuer: connection.issuer ?? host })}</p>
        <p className="connection-note">{fill(t.grantedScope, { scope: connection.scope || t.defaultScope })}</p>
        {connection.needsSignIn ? <p role="alert">{t.reconnect}</p> : null}
      </> : null}
      {rejectedToken ? <p role="alert">{t.tokenRejected}</p> : <>
        <fieldset className="connection-tools" disabled={connection.needsSignIn}>
          <legend>{t.tools}</legend>
          <p className="connection-note">{issues ? t.issuesTool : t.toolFromServer}</p>
          {connection.tools.length === 0 ? <p>{t.noTools}</p> : null}
          {connection.tools.map((tool) => (
            <label className="connection-tool" key={tool.name}>
              <input
                type="checkbox"
                checked={selected.has(tool.name)}
                disabled={busy}
                onChange={() => toggle(tool.name)}
              />
              <span>
                <strong>{tool.name}</strong>
                <small>{issues ? t.readOnly : tool.readOnly ? t.reportedRead : t.mayWrite}</small>
                {!issues && tool.description ? <small>{tool.description}</small> : null}
              </span>
            </label>
          ))}
        </fieldset>
        {enabled.length === 0 && connection.tools.length > 0 ? (
          <p className="connection-note">{t.noneEnabled}</p>
        ) : null}
        <p className="connection-note">{t.approval}</p>
      </>}
      {connection.authentication === 'token' ? <div className="connection-replace">
        <p className="connection-note">{t.tokenScope}</p>
        <TextField label={t.replaceToken} note={t.replaceNote} type="password"
          value={replacement} autoComplete="off" spellCheck={false}
          onChange={(event) => setReplacement(event.target.value)} />
        <Button disabled={busy || replacement.length === 0} onClick={() => void replaceToken()}>
          {t.replace}
        </Button>
      </div> : null}
      {!connection.needsSignIn && connection.enabledTools.length > 0 ? (
        <div className="connection-use">
          <p>{t.use}</p>
          <code>{`@${connection.name} ${issues ? t.issuesExample : t.example}`}</code>
          <p>{t.localSeparate}</p>
        </div>
      ) : null}
      <div className="actions">
        {!rejectedToken ? (
          <Button kind="main" disabled={!changed || busy || connection.needsSignIn} onClick={() => void save()}>
            {t.save}
          </Button>
        ) : null}
        <Button kind="danger" disabled={busy} onClick={() => void disconnect()}>
          {t.remove}
        </Button>
      </div>
      {connection.authentication === 'token' ? <p className="connection-note">{t.localTokenRemoval}</p> : null}
      {saved && !connection.needsSignIn ? <p className="connections-notice" role="status">{t.saved}</p> : null}
      <Problem text={problem ? fill(t.failure, { why: explain(problem) }) : undefined} />
    </article>
  );
}
