import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import type {
  ICodeRequest,
  IOpenSessionBody,
  IRequestCodeBody,
  ISessionView,
} from '../../../shared/contract';
import { staticPath } from '../../../shared/static-pages';
import { ApiError, call, failureOf } from '../../api';
import { useWords } from '../../words';
import { Field, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { CodeInput, CODE_DIGITS } from './CodeInput';
import {
  keepCodeRequests,
  keptCodeRequests,
  requestsOf,
  RESEND_MS,
  type ICodeRequestKept,
} from './code-request';
import { useRequest, useTitle } from './hooks';
import { Moved } from './Moved';

/** Who the code comes from, for a person looking through a spam folder. */
const MAIL_SENDER = 'desk@mail.robota.io';
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

type TUser = NonNullable<ISessionView['user']>;

/** Until when asking again brings no mail. */
const secondsToResend = ([newest]: readonly ICodeRequestKept[]) =>
  newest ? Math.max(0, Math.ceil((newest.askedAt + RESEND_MS - Date.now()) / 1_000)) : 0;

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
  /** Newest first, and of every address: whoever mistypes theirs and comes back has a code under way. */
  const [asked, setAsked] = useState<readonly ICodeRequestKept[]>(keptCodeRequests);
  /** The address the code step is for. */
  const [entering, setEntering] = useState<string | undefined>(asked[0]?.email);
  const [email, setEmail] = useState(entering ?? '');
  const [malformed, setMalformed] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  useTitle(`${t('signIn.title')} · ${t('common.brand')}`);

  // Together with what is on screen, so a reload right after it finds the same.
  useLayoutEffect(() => {
    keepCodeRequests(entering === undefined ? [] : requestsOf(asked, entering));
  }, [asked, entering]);

  const sendCode = async (address: string) => {
    const body: IRequestCodeBody = { email: address, locale };
    const answer = await run(() => call<ICodeRequest>('POST', '/session/code', { body }));
    if (!answer) return false;
    const { requestId } = answer;
    setAsked((before) => [{ email: address, requestId, askedAt: Date.now() }, ...before]);
    setEntering(address);
    return true;
  };

  if (entering !== undefined)
    return (
      <EnterCode
        email={entering}
        requests={requestsOf(asked, entering)}
        onOver={(requestId) =>
          setAsked((all) =>
            all.map((entry) => (entry.requestId === requestId ? { ...entry, over: true } : entry)),
          )
        }
        onSignedIn={(user) => {
          keepCodeRequests([]);
          onSignedIn(user);
        }}
        onResend={() => sendCode(entering)}
        resendFailure={failure && <Problem failure={failure} />}
        onChangeAddress={() => {
          setFailure(undefined);
          setEntering(undefined);
        }}
      />
    );
  return (
    <main id="content" tabIndex={-1} className="page narrow sign-in">
      <h1>{t('signIn.title')}</h1>
      <p className="lede">{t('signIn.lede')}</p>
      <Moved />
      {(left === 'ended' || left === 'elsewhere') && (
        <p className="notice">{t(`signIn.${left}`)}</p>
      )}
      {closed && <p className="notice">{t('signIn.closed')}</p>}
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const address = email.trim();
          const shaped = EMAIL_SHAPE.test(address);
          setMalformed(!shaped);
          if (!shaped) return;
          // Back to an address whose code is on the way: asking again would bring none.
          if (secondsToResend(requestsOf(asked, address)) > 0) setEntering(address);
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
  email: string;
  /** Those of this address whose codes can still live, newest first. */
  requests: readonly ICodeRequestKept[];
  /** The server said that this request opens nothing any more. */
  onOver: (requestId: string) => void;
  onSignedIn: (user: TUser) => void;
  onResend: () => Promise<boolean>;
  resendFailure: React.ReactNode;
  onChangeAddress: () => void;
}

function EnterCode(props: IEnterCodeProps) {
  const { email, requests, onOver, onSignedIn, onResend, resendFailure, onChangeAddress } = props;
  const { t } = useWords();
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const { pending, failure, setFailure, run } = useRequest();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  // Read from the requests on every render, so the button is never there for a moment after a new one.
  const wait = secondsToResend(requests);
  const waiting = wait > 0;
  const [, setTick] = useState(0);

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);

  /**
   * A code belongs to one request, and which one its mail was for is not known: the newest may have
   * brought no mail. So those before it are tried as well, but only while the answer is that a request
   * has no code to check; a wrong code is a spent try and ends it.
   */
  const open = async (value: string): Promise<ISessionView> => {
    for (const { requestId } of requests.filter(({ over }) => !over)) {
      const body: IOpenSessionBody = { email, code: value, requestId };
      try {
        return await call<ISessionView>('POST', '/session', { body });
      } catch (error) {
        if (failureOf(error) !== 'code_expired') throw error;
        onOver(requestId);
      }
    }
    throw new ApiError('code_expired');
  };
  const submit = async (value: string) => {
    const session = await run(() => open(value));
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
