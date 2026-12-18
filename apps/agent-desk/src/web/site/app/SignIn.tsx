import { useEffect, useId, useRef, useState } from 'react';

import type {
  ICodeRequest,
  IOpenSessionBody,
  IRequestCodeBody,
  ISessionView,
} from '../../../shared/contract';
import { staticPath } from '../../../shared/static-pages';
import { call } from '../../api';
import { useWords } from '../../words';
import { Field, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { CodeInput, CODE_DIGITS } from './CodeInput';
import { keepCodeRequest, keptCodeRequest, RESEND_MS, type ICodeRequestKept } from './code-request';
import { useRequest, useTitle } from './hooks';

/** Who the code comes from, for a person looking through a spam folder. */
const MAIL_SENDER = 'desk@mail.robota.io';
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

type TUser = NonNullable<ISessionView['user']>;

/** Until when asking again brings no mail. */
const secondsToResend = ({ askedAt }: ICodeRequestKept) =>
  Math.max(0, Math.ceil((askedAt + RESEND_MS - Date.now()) / 1_000));

export function SignIn({ onSignedIn }: { onSignedIn: (user: TUser) => void }) {
  const { t, locale } = useWords();
  const [request, setRequest] = useState(() => keptCodeRequest());
  const [entering, setEntering] = useState(request !== undefined);
  const [email, setEmail] = useState(request?.email ?? '');
  const [malformed, setMalformed] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  useTitle(`${t('signIn.title')} · ${t('common.brand')}`);

  const sendCode = async (address: string) => {
    const body: IRequestCodeBody = { email: address, locale };
    const answer = await run(() => call<ICodeRequest>('POST', '/session/code', { body }));
    if (!answer) return false;
    enter({ email: address, requestId: answer.requestId, askedAt: Date.now() });
    return true;
  };
  const enter = (asked: ICodeRequestKept) => {
    keepCodeRequest(asked);
    setRequest(asked);
    setEntering(true);
  };

  if (request && entering)
    return (
      <EnterCode
        request={request}
        onSignedIn={(user) => {
          keepCodeRequest(undefined);
          onSignedIn(user);
        }}
        onResend={() => sendCode(request.email)}
        resendFailure={failure && <Problem failure={failure} />}
        onChangeAddress={() => {
          keepCodeRequest(undefined);
          setFailure(undefined);
          setEntering(false);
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
          if (!shaped) return;
          // Back to the same address: its code is on the way, and asking again would bring none but
          // would make that one useless.
          const same = request?.email.toLowerCase() === address.toLowerCase();
          if (request && same && secondsToResend(request) > 0) enter(request);
          else void sendCode(address);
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
  /** The latest one for this address; only its code works. */
  request: ICodeRequestKept;
  onSignedIn: (user: TUser) => void;
  onResend: () => Promise<boolean>;
  resendFailure: React.ReactNode;
  onChangeAddress: () => void;
}

function EnterCode({
  request,
  onSignedIn,
  onResend,
  resendFailure,
  onChangeAddress,
}: IEnterCodeProps) {
  const { t } = useWords();
  const [code, setCode] = useState('');
  const { email, requestId } = request;
  const [wait, setWait] = useState(() => secondsToResend(request));
  const [resent, setResent] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(secondsToResend(request)), 1_000);
    return () => clearTimeout(timer);
  }, [wait, request]);
  useEffect(() => {
    setWait(secondsToResend(request));
  }, [request]);
  // A used-up request is nothing to come back to after a reload.
  useEffect(() => {
    if (failure === 'code_expired') keepCodeRequest(undefined);
  }, [failure]);

  const submit = async (value: string) => {
    const body: IOpenSessionBody = { email, code: value, requestId };
    const session = await run(() => call<ISessionView>('POST', '/session', { body }));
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
