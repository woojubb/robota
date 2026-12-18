import { call } from '../../api';
import { useWords } from '../../words';
import { Problem } from '../../ui/kit';
import { navigate } from '../router';
import { TypedConfirmation } from './TypedConfirmation';
import { useRequest, useTitle } from './hooks';

export function Account({ email, onSignedOut }: { email: string; onSignedOut: () => void }) {
  const { t } = useWords();
  const signOut = useRequest();
  const erase = useRequest();
  useTitle(`${t('account.title')} · ${t('common.brand')}`);
  const leave = async (request: ReturnType<typeof useRequest>, path: string) => {
    const done = await request.run(async () => {
      await call('DELETE', path);
      return true;
    });
    if (!done) return;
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
          onClick={() => void leave(signOut, '/session')}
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
        onConfirm={() => void leave(erase, '/account')}
      />
    </main>
  );
}
