import { useLayoutEffect, useRef, useState } from 'react';

import type { IRoutes } from '../../shared/contract';
import { Problem, useAttempt } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/connections';
import { Button } from '../ui';

export function BrowserSignIn({ name, url, disabled }: { name: string; url: string; disabled: boolean }) {
  const desk = useDesk();
  const t = useWords(words);
  const { busy, problem, attempt } = useAttempt();
  const [redirect, setRedirect] = useState<IRoutes['POST /connections/oauth/start']['answer']>();
  async function begin() {
    setRedirect(await attempt(() => desk.call('POST /connections/oauth/start', { body: { name, url } })));
  }
  return (
    <div className="connection-note">
      <Button kind="quiet" disabled={disabled || busy} onClick={() => void begin()}>{t.oauthStart}</Button>
      <Problem text={problem ? t.oauthUnsupported : undefined} />
      {redirect ? <>
        <p>{fill(t.oauthIssuer, { issuer: redirect.issuer })}</p>
        <p>{fill(t.requestedScope, { scope: redirect.scope || t.defaultScope })}</p>
        <a rel="noreferrer" href={redirect.url}>{t.continueSignIn}</a>
      </> : null}
    </div>
  );
}

export function signInReturn() {
  const url = new URL(location.href);
  const params = url.searchParams;
  if (url.pathname !== '/app/settings' || !['state', 'code', 'error'].some((name) => params.has(name)))
    return undefined;
  const one = (name: string) => params.getAll(name).length === 1 ? params.get(name) : null;
  const state = one('state') ?? '';
  const code = one('code');
  const issuer = one('iss');
  return !params.has('error') && code && issuer ? { state, code, issuer } : { state };
}

/** Strip the response before the next paint. Never redeem twice, including a strict-mode remount. */
export function SignInResult({ refresh }: { refresh: () => void }) {
  const desk = useDesk();
  const t = useWords(words);
  const [response] = useState(signInReturn);
  const started = useRef(false);
  const [result, setResult] = useState<string>();
  useLayoutEffect(() => {
    if (!response || started.current) return;
    started.current = true;
    history.replaceState(null, '', '/app/settings');
    void desk.call('POST /connections/oauth/finish', { body: response }).then(
      ({ connection }) => {
        setResult(fill(t.oauthSuccess, { name: connection.name }));
        refresh();
      },
      () => setResult(t.oauthFailed),
    );
  }, [response, desk.call, refresh, t]);
  return response ? <p role="status">{result ?? t.checking}</p> : null;
}
