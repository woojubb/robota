import { useEffect, useId, useRef, useState } from 'react';

import type { ISessionView } from '../../../shared/contract';
import { staticPath } from '../../../shared/static-pages';
import { call } from '../../api';
import { useWords } from '../../words';
import { Field, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { CodeInput, CODE_DIGITS } from './CodeInput';
import { useRequest, useTitle } from './hooks';

/** The server sends one code a minute to an address. */
const RESEND_SECONDS = 60;
/** Who the code comes from, for a person looking through a spam folder. */
const MAIL_SENDER = 'desk@mail.robota.io';
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

type TUser = NonNullable<ISessionView['user']>;

export function SignIn({ onSignedIn }: { onSignedIn: (user: TUser) => void }) {
  const { t, locale } = useWords();
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string>();
  const [malformed, setMalformed] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  useTitle(`${t('signIn.title')} · ${t('common.brand')}`);

  const sendCode = async (address: string) => {
    const sent = await run(async () => {
      await call('POST', '/session/code', { body: { email: address, locale } });
      return true;
    });
    if (sent) setSentTo(address);
    return sent ?? false;
  };

  if (sentTo)
    return (
      <EnterCode
        email={sentTo}
        onSignedIn={onSignedIn}
        onResend={() => sendCode(sentTo)}
        resendFailure={failure && <Problem failure={failure} />}
        onChangeAddress={() => {
          setFailure(undefined);
          setSentTo(undefined);
        }}
      />
    );
  return (
    <main id="content" tabIndex={-1} className="page narrow sign-in">
      <h1>{t('signIn.title')}</h1>
      <p className="lede">{t('signIn.lede')}</p>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const address = email.trim();
          const shaped = EMAIL_SHAPE.test(address);
          setMalformed(!shaped);
          if (shaped) void sendCode(address);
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
  onSignedIn: (user: TUser) => void;
  onResend: () => Promise<boolean>;
  resendFailure: React.ReactNode;
  onChangeAddress: () => void;
}

function EnterCode({
  email,
  onSignedIn,
  onResend,
  resendFailure,
  onChangeAddress,
}: IEnterCodeProps) {
  const { t } = useWords();
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(RESEND_SECONDS);
  const [resent, setResent] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1_000);
    return () => clearTimeout(timer);
  }, [wait]);

  const submit = async (value: string) => {
    const session = await run(() =>
      call<ISessionView>('POST', '/session', { body: { email, code: value } }),
    );
    if (session?.user) onSignedIn(session.user);
    else {
      setCode('');
      input.current?.focus();
    }
  };

  return (
    <main id="content" tabIndex={-1} className="page narrow sign-in">
      <h1>{t('signIn.codeTitle')}</h1>
      <p className="lede">{t('signIn.codeLede', { email })}</p>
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
                  setWait(RESEND_SECONDS);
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
