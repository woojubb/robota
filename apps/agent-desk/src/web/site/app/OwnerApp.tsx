import { useEffect, useState } from 'react';

import type { ISessionView } from '../../../shared/contract';
import { call, onSignedOut } from '../../api';
import '../../styles/owner.css';
import { useWords } from '../../words';
import { Problem } from '../../ui/kit';
import { Footer, Header } from '../Frame';
import { Link } from '../Link';
import type { TRoute } from '../router';
import { Account } from './Account';
import { AgentPage } from './AgentPage';
import { CreateAgent } from './CreateAgent';
import { Desk } from './Desk';
import { SignIn } from './SignIn';
import { useLoad } from './hooks';

type TOwnerRoute = Extract<TRoute, { page: 'desk' | 'create' | 'account' | 'agent' }>;

export default function OwnerApp({ route }: { route: TOwnerRoute }) {
  const { t } = useWords();
  const session = useLoad('session', (signal) => call<ISessionView>('GET', '/session', { signal }));
  const [user, setUser] = useState<ISessionView['user']>();
  const known = user === undefined ? session.data?.user : user;

  // Whichever request finds the session gone, the page asks to sign in and then goes on where it was.
  useEffect(() => {
    onSignedOut(() => setUser(null));
    return () => onSignedOut(undefined);
  }, []);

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
        <SignIn onSignedIn={setUser} />
        <Footer />
      </>
    );
  return (
    <>
      <Header>
        <Link href="/app">{t('site.agents')}</Link>
        <Link href="/app/account" aria-current={route.page === 'account' ? 'page' : undefined}>
          {t('site.account')}
        </Link>
      </Header>
      {route.page === 'desk' && <Desk />}
      {route.page === 'create' && <CreateAgent />}
      {route.page === 'account' && (
        <Account email={known.email} onSignedOut={() => setUser(null)} />
      )}
      {route.page === 'agent' && <AgentPage key={route.id} id={route.id} tab={route.tab} />}
      {route.page !== 'agent' && <Footer />}
    </>
  );
}
