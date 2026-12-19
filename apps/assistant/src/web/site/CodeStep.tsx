import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import { ask, CallError } from '../app/client';
import { fill, useLocale } from '../app/words';
import { Button } from '../ui';
import { secondsToResend, type ICodeRequest } from './code-requests';
import { CODE_DIGITS, CodeField } from './CodeField';
import { ContactLink, Filled, useSiteWords, wrongOf, type TWrong } from './words';

interface ICodeStepProps {
  email: string;
  closed: boolean;
  /** Those of this address, the newest first. */
  requests: readonly ICodeRequest[];
  /** Nothing opens with this request any more. */
  onOver: (requestId: string) => void;
  onAgain: () => Promise<void>;
  onOther: () => void;
  onSignedIn: (isNew: boolean) => void;
}

/** Counts down to when another mail may be asked for. */
function useWait(askedAt: number): number {
  const [, tick] = useState(0);
  const wait = secondsToResend(askedAt);
  const waiting = wait > 0;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => tick((count) => count + 1), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);
  return wait;
}

export function CodeStep(props: ICodeStepProps) {
  const { email, closed, requests, onOver, onAgain, onOther, onSignedIn } = props;
  const locale = useLocale();
  const { signIn } = useSiteWords();
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState<TWrong>();
  const [state, setState] = useState<'typing' | 'checking' | 'sent-again'>('typing');
  const [askedAt, setAskedAt] = useState(requests[0]?.askedAt ?? 0);
  const wait = useWait(askedAt);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const focus = () => input.current?.focus({ preventScroll: true });
  useEffect(focus, []);

  /**
   * Which request the newest mail belongs to is not known, because one may have brought no mail. The ones
   * before it are tried as well, but only while the answer is that there is no code to compare: a wrong
   * one is a spent try.
   */
  const open = async (digits: string): Promise<{ isNew: boolean }> => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const { requestId } of requests) {
      try {
        return await ask('POST', '/session', {
          body: { email, requestId, code: digits, locale, zone },
        });
      } catch (error) {
        if (!(error instanceof CallError && error.code === 'code_expired')) throw error;
        onOver(requestId);
      }
    }
    throw new CallError('code_expired');
  };
  const submit = async (digits: string) => {
    setWrong(undefined);
    setState('checking');
    try {
      const { isNew } = await open(digits);
      onSignedIn(isNew);
    } catch (error) {
      setWrong(wrongOf(error));
      setState('typing');
      setCode('');
      focus();
    }
  };
  const again = async () => {
    setWrong(undefined);
    setCode('');
    try {
      await onAgain();
      setAskedAt(Date.now());
      setState('sent-again');
    } catch (error) {
      setWrong(wrongOf(error));
    }
    focus();
  };

  const said = { typing: signIn.lasts, checking: signIn.checking, 'sent-again': signIn.sentAgain };
  return (
    <form className="sign-in" onSubmit={(event: FormEvent) => event.preventDefault()}>
      <p className="sign-in-sent">{signIn.sent}</p>
      <p>
        <Filled text={signIn.sentTo} parts={{ email: <b>{email}</b> }} />
      </p>
      <CodeField
        ref={input}
        value={code}
        readOnly={state === 'checking'}
        aria-label={signIn.code}
        aria-describedby={id}
        aria-invalid={wrong ? true : undefined}
        onChange={(digits) => {
          if (state === 'checking') return;
          setCode(digits);
          if (digits) setWrong(undefined);
          if (digits.length === CODE_DIGITS) void submit(digits);
        }}
      />
      <p
        id={id}
        className={wrong ? 'sign-in-wrong' : undefined}
        role={wrong ? 'alert' : 'status'}
        key={wrong ? 'wrong' : 'state'}
      >
        {wrong ? signIn.wrong[wrong] : said[state]}
      </p>
      {closed ? (
        <p>
          <Filled text={signIn.sentClosed} parts={{ contact: <ContactLink /> }} />
        </p>
      ) : null}
      <div className="actions">
        <Button disabled={wait > 0 || state === 'checking'} onClick={() => void again()}>
          {wait > 0 ? fill(signIn.againIn, { seconds: wait }) : signIn.again}
        </Button>
        <Button kind="quiet" onClick={onOther}>
          {signIn.other}
        </Button>
      </div>
    </form>
  );
}
