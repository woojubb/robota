import { useState } from 'react';

import { call } from '../../api';
import { useWords } from '../../words';
import { Ask, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { navigate } from '../router';
import { TypedConfirmation } from './TypedConfirmation';
import { forgetEverywhere, unsavedAnywhere } from './drafts';
import { useRequest, useTitle } from './hooks';

interface IAccountProps {
  email: string;
  onSignedOut: () => void;
  onErased: () => void;
}

export function Account({ email, onSignedOut, onErased }: IAccountProps) {
  const { t } = useWords();
  const signOut = useRequest();
  const erase = useRequest();
  useTitle(`${t('account.title')} · ${t('common.brand')}`);
  const [asking, setAsking] = useState(false);
  const end = async (request: ReturnType<typeof useRequest>, path: string) => {
    const done = await request.run(async () => {
      await call('DELETE', path);
      return true;
    });
    // Nothing of a person who leaves stays in this browser.
    if (done) forgetEverywhere();
    return done;
  };
  const leave = async () => {
    setAsking(false);
    if (!(await end(signOut, '/session'))) return;
    onSignedOut();
    navigate('/');
  };
  return (
    <main id="content" tabIndex={-1} className="page narrow owner-page">
      <h1>{t('account.title')}</h1>
      <section className="account-row">
        <div>
          <p className="soft">{t('account.email')}</p>
          <p className="account-email">{email}</p>
        </div>
        <button
          type="button"
          className="button quiet"
          disabled={signOut.pending}
          onClick={() => (unsavedAnywhere(email) ? setAsking(true) : void leave())}
        >
          {t('account.signOut')}
        </button>
      </section>
      {signOut.failure && <Problem failure={signOut.failure} />}
      <TypedConfirmation
        title={t('account.deleteTitle')}
        text={t('account.deleteText')}
        prompt={t('account.deleteConfirm', { email })}
        expected={email}
        action={t('account.deleteButton')}
        pending={erase.pending}
        failure={erase.failure}
        onConfirm={async () => {
          if (await end(erase, '/account')) onErased();
        }}
      />
      {asking && (
        <Ask
          title={t('account.signOutTitle')}
          text={t('account.signOutText')}
          stay={t('account.signOutStay')}
          go={t('account.signOut')}
          onStay={() => setAsking(false)}
          onGo={() => void leave()}
        />
      )}
    </main>
  );
}

/** The last word after an account was deleted. */
export function Erased() {
  const { t } = useWords();
  useTitle(`${t('account.deletedTitle')} · ${t('common.brand')}`);
  return (
    <main id="content" tabIndex={-1} className="page narrow blank">
      <div role="alert">
        <h1>{t('account.deletedTitle')}</h1>
      </div>
      <p>
        {t('account.deletedText')} {t('agent.deleteCopies')}
      </p>
      <p>
        <Link href="/">{t('site.missingLink')}</Link>
      </p>
    </main>
  );
}
