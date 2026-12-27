import { useEffect, useRef, useState } from 'react';

import type { ISessionView } from '../../../shared/contract';
import { call, onSignedOut } from '../../api';
import '../../styles/owner.css';
import { useWords } from '../../words';
import { Problem } from '../../ui/kit';
import { Footer, Header } from '../Frame';
import { Link } from '../Link';
import { navigate, type TRoute } from '../router';
import { Account, Erased } from './Account';
import { AgentPage } from './AgentPage';
import { CreateAgent } from './CreateAgent';
import { Desk } from './Desk';
import { SignIn } from './SignIn';
import { arrive, onLetGo } from '../leaving';
import { DraftOwner, draftWriters, setPerson } from './drafts';
import { useLoad } from './hooks';

type TOwnerRoute = Extract<TRoute, { page: 'desk' | 'create' | 'account' | 'agent' }>;

export default function OwnerApp({ route }: { route: TOwnerRoute }) {
  const { t } = useWords();
  const session = useLoad('session', (signal) => call<ISessionView>('GET', '/session', { signal }));
  const [user, setUser] = useState<ISessionView['user']>();
  const known = user === undefined ? session.data?.user : user;
  /** Why nobody is signed in any more, when the person did not ask for it, or asked for more. */
  const [left, setLeft] = useState<'ended' | 'elsewhere' | 'erased'>();
  const email = known?.email;
  const inside = useRef(email);
  inside.current = email;
  /** Who was signed in last in this tab, as far as the page knows. */
  const last = useRef(email);
  useEffect(() => {
    if (!email) return;
    last.current = email;
    setPerson(email);
    arrive();
  }, [email]);

  // Whichever request finds the session gone, the page asks to sign in and then goes on where it was.
  useEffect(() => {
    onSignedOut(() => {
      if (inside.current) setLeft('ended');
      setUser(null);
    });
    return () => onSignedOut(undefined);
  }, []);
  useEffect(
    () =>
      onLetGo((elsewhere) => {
        if (!elsewhere || !inside.current) return;
        setLeft('elsewhere');
        setUser(null);
      }),
    [],
  );
  const enter = (next: NonNullable<ISessionView['user']>) => {
    const before = last.current ? [last.current] : draftWriters();
    // The page that is open belongs to somebody else.
    if (before.length > 0 && !before.includes(next.email))
      navigate('/app', { replace: true, force: true });
    setLeft(undefined);
    setUser(next);
  };

  if (known === undefined)
    return (
      <>
        <Header />
        <main id="content" tabIndex={-1} className="page narrow blank">
          {session.failure ? (
            <>
              <Problem failure={session.failure} />
              <p>
                <button type="button" className="button quiet" onClick={session.reload}>
                  {t('common.tryAgain')}
                </button>
              </p>
            </>
          ) : (
            <p className="waiting" role="status">
              {t('common.loading')}
            </p>
          )}
        </main>
      </>
    );
  if (known === null)
    return (
      <>
        <Header />
        {left === 'erased' && route.page === 'account' ? (
          <Erased />
        ) : (
          <SignIn
            left={left === 'elsewhere' || draftWriters().length === 0 ? left : 'ended'}
            closed={session.data?.signUp === false}
            onSignedIn={enter}
          />
        )}
        <Footer />
      </>
    );
  return (
    <DraftOwner value={known.email}>
      <Header>
        <Link href="/app" aria-current={route.page === 'desk' ? 'page' : undefined}>
          {t('site.agents')}
        </Link>
        <Link href="/app/account" aria-current={route.page === 'account' ? 'page' : undefined}>
          {t('site.account')}
        </Link>
      </Header>
      {route.page === 'desk' && <Desk />}
      {route.page === 'create' && <CreateAgent />}
      {route.page === 'account' && (
        <Account
          email={known.email}
          onSignedOut={() => setUser(null)}
          onErased={() => {
            setLeft('erased');
            setUser(null);
          }}
        />
      )}
      {route.page === 'agent' && <AgentPage key={route.id} id={route.id} tab={route.tab} />}
      {route.page !== 'agent' && <Footer />}
    </DraftOwner>
  );
}
