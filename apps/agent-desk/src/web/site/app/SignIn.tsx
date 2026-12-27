import {
  CODE_DIGITS,
  CodeInput,
  looksLikeAddress,
  useMailedCode,
  type IMailedCode,
} from '@robota-sdk/service-kit/web';
import { useEffect, useId, useRef, useState } from 'react';

import type { ISessionView } from '../../../shared/contract';
import { staticPath } from '../../../shared/static-pages';
import { useWords } from '../../words';
import { Field, Problem } from '../../ui/kit';
import { CODE_REQUESTS } from '../leaving';
import { Link } from '../Link';
import { useRequest, useTitle } from './hooks';
import { Moved } from './Moved';

/** Who the code comes from, for a person looking through a spam folder. */
const MAIL_SENDER = 'desk@mail.robota.io';

type TUser = NonNullable<ISessionView['user']>;

interface ISignInProps {
  onSignedIn: (user: TUser) => void;
  /**
   * Why a person who was here has to sign in: the session ended under their hands, or left something
   * unsaved in this tab; or they signed out in another one.
   */
  left?: 'ended' | 'elsewhere' | 'erased';
  /** No new accounts are made for now. */
  closed?: boolean;
}

export function SignIn({ onSignedIn, left, closed }: ISignInProps) {
  const { t, locale } = useWords();
  const mailed = useMailedCode<ISessionView>({
    storage: () => sessionStorage,
    key: CODE_REQUESTS,
    locale,
    resumes: true,
  });
  const { entering } = mailed;
  const [email, setEmail] = useState('');
  const [malformed, setMalformed] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  useTitle(`${t('signIn.title')} · ${t('common.brand')}`);

  if (entering !== undefined)
    return (
      <EnterCode
        email={entering}
        mailed={mailed}
        onSignedIn={onSignedIn}
        onResend={async () => (await run(() => mailed.again().then(() => true))) ?? false}
        resendFailure={failure && <Problem failure={failure} />}
        onChangeAddress={() => {
          setFailure(undefined);
          setEmail(entering);
          mailed.other();
        }}
      />
    );
  return (
    <main id="content" tabIndex={-1} className="page sign-in">
      <div className="entry-heading">
        <h1>{t('signIn.title')}</h1>
        <p className="lede">{t('signIn.lede')}</p>
        <Moved />
        {(left === 'ended' || left === 'elsewhere') && (
          <p className="notice">{t(`signIn.${left}`)}</p>
        )}
        {closed && <p className="notice">{t('signIn.closed')}</p>}
      </div>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const address = email.trim();
          const shaped = looksLikeAddress(address);
          setMalformed(!shaped);
          if (shaped) void run(() => mailed.begin(address));
        }}
      >
        <Field
          label={t('signIn.email')}
          note={malformed && <Problem>{t('signIn.emailWrong')}</Problem>}
        >
          {(props) => (
            <input
              {...props}
              className="input"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              aria-invalid={malformed || undefined}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
        </Field>
        {failure && <Problem failure={failure} />}
        <div className="actions">
          <button type="submit" className="button" disabled={pending}>
            {t(pending ? 'signIn.sending' : 'signIn.sendCode')}
          </button>
        </div>
        <p className="aside agree">
          {t('signIn.terms')} <Link href={staticPath('terms', locale)}>{t('common.terms')}</Link>{' '}
          <Link href={staticPath('privacy', locale)}>{t('common.privacy')}</Link>
        </p>
      </form>
    </main>
  );
}

interface IEnterCodeProps {
  email: string;
  mailed: IMailedCode<ISessionView>;
  onSignedIn: (user: TUser) => void;
  onResend: () => Promise<boolean>;
  resendFailure: React.ReactNode;
  onChangeAddress: () => void;
}

function EnterCode(props: IEnterCodeProps) {
  const { email, mailed, onSignedIn, onResend, resendFailure, onChangeAddress } = props;
  const { wait } = mailed;
  const { t } = useWords();
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = async (value: string) => {
    const session = await run(() => mailed.open(value));
    if (session?.user) onSignedIn(session.user);
    else {
      setCode('');
      input.current?.focus();
    }
  };

  return (
    <main id="content" tabIndex={-1} className="page sign-in">
      <div className="entry-heading">
        <h1>{t('signIn.codeTitle')}</h1>
        <p className="lede">{t('signIn.codeLede', { email })}</p>
      </div>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (code.length === CODE_DIGITS) void submit(code);
        }}
      >
        <div className="field">
          <label htmlFor={id}>{t('signIn.code')}</label>
          <CodeInput
            id={id}
            ref={input}
            className="input code"
            value={code}
            readOnly={pending}
            aria-invalid={failure ? true : undefined}
            aria-describedby={`${id}-state`}
            onChange={(value) => {
              setCode(value);
              if (value) setFailure(undefined);
            }}
            onComplete={(value) => void submit(value)}
          />
          <div id={`${id}-state`} className="code-state">
            {pending && <p role="status">{t('signIn.checking')}</p>}
            {failure && <Problem failure={failure} />}
            {!pending && !failure && resent && <p role="status">{t('signIn.resent')}</p>}
            {resendFailure}
          </div>
        </div>
        <div className="code-actions">
          {wait > 0 ? (
            <p className="aside">{t('signIn.resendIn', { count: wait })}</p>
          ) : (
            <>
              {/* The service never learns that a mail was not delivered, so the person has to look. */}
              <p className="aside no-mail">{t('signIn.noMail', { email, sender: MAIL_SENDER })}</p>
              <button
                type="button"
                className="text-button"
                onClick={async () => {
                  setFailure(undefined);
                  setCode('');
                  if (!(await onResend())) return;
                  setResent(true);
                  input.current?.focus();
                }}
              >
                {t('signIn.resend')}
              </button>
            </>
          )}
          <button type="button" className="text-button" onClick={onChangeAddress}>
            {t('signIn.change')}
          </button>
        </div>
      </form>
    </main>
  );
}
