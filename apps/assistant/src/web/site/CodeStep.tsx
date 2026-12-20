import { hereZone, type IMailedCode } from '@robota-sdk/service-kit/web';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import { fill, useLocale } from '../app/words';
import { Button } from '../ui';
import { CodeField } from './CodeField';
import { ContactLink, Filled, useSiteWords, wrongOf, type TWrong } from './words';

interface ICodeStepProps {
  email: string;
  closed: boolean;
  mailed: IMailedCode<{ isNew: boolean }>;
  onOther: () => void;
  onSignedIn: (isNew: boolean) => void;
}

export function CodeStep({ email, closed, mailed, onOther, onSignedIn }: ICodeStepProps) {
  const locale = useLocale();
  const { signIn } = useSiteWords();
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState<TWrong>();
  const [state, setState] = useState<'typing' | 'checking' | 'sent-again'>('typing');
  const { wait } = mailed;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const focus = () => input.current?.focus({ preventScroll: true });
  useEffect(focus, []);

  const submit = async (digits: string) => {
    setWrong(undefined);
    setState('checking');
    try {
      const { isNew } = await mailed.open(digits, { locale, zone: hereZone() });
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
      await mailed.again();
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
          setCode(digits);
          if (digits) setWrong(undefined);
        }}
        onComplete={(digits) => void submit(digits)}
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
