/** Signing in with nothing but an address: the address first, then the six digits that were mailed there. */
import { looksLikeAddress, useMailedCode } from '@robota-sdk/service-kit/web';
import { useState, type FormEvent } from 'react';

import { staticPath } from '../../shared/static-pages';
import { failureOf } from '../app/client';
import { useLocale } from '../app/words';
import { Button } from '../ui';
import { CodeStep } from './CodeStep';
import './sign-in.css';
import { ContactLink, Filled, useSiteWords, wrongOf, type TWrong } from './words';

interface ISignInFormProps {
  onSignedIn: (isNew: boolean) => void;
  /** New people are not taken for now. */
  closed: boolean;
  /** Takes up a code that was asked for before a reload. Only one form of a page does. */
  resumes?: boolean;
}

export function SignInForm({ onSignedIn, closed, resumes = false }: ISignInFormProps) {
  const locale = useLocale();
  const { signIn } = useSiteWords();
  const mailed = useMailedCode<{ isNew: boolean }>({
    storage: () => sessionStorage,
    key: 'sign-in-codes',
    locale,
    resumes,
  });
  const { entering } = mailed;
  const [email, setEmail] = useState('');
  const [wrong, setWrong] = useState<TWrong>();
  const [pending, setPending] = useState(false);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!looksLikeAddress(address)) return setWrong('email');
    setWrong(undefined);
    setPending(true);
    try {
      await mailed.begin(address);
    } catch (error) {
      setWrong(failureOf(error) === 'invalid' ? 'email' : wrongOf(error));
    } finally {
      setPending(false);
    }
  };

  if (entering !== undefined)
    return (
      <CodeStep
        key={entering}
        email={entering}
        closed={closed}
        mailed={mailed}
        onOther={() => {
          setEmail(entering);
          mailed.other();
        }}
        onSignedIn={onSignedIn}
      />
    );
  const said = wrong ? signIn.wrong[wrong] : undefined;
  return (
    <form className="sign-in" noValidate onSubmit={(event) => void start(event)}>
      <div className="sign-in-address">
        <input
          className="pd-input"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          aria-label={signIn.email}
          placeholder={signIn.email}
          aria-invalid={wrong === 'email' ? true : undefined}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Button kind="now" type="submit" disabled={pending}>
          {pending ? signIn.sending : signIn.start}
        </Button>
      </div>
      {said ? (
        <p className="sign-in-wrong" role="alert">
          {said}
        </p>
      ) : null}
      <p>
        {closed ? (
          <Filled text={signIn.closed} parts={{ contact: <ContactLink /> }} />
        ) : (
          signIn.note
        )}
      </p>
      <p className="sign-in-agree">
        <Filled
          text={signIn.agree}
          parts={{
            terms: <a href={staticPath('terms', locale)}>{signIn.terms}</a>,
            privacy: <a href={staticPath('privacy', locale)}>{signIn.privacy}</a>,
          }}
        />
      </p>
      <noscript>
        <p className="sign-in-wrong">{signIn.script}</p>
      </noscript>
    </form>
  );
}
