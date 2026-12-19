/** Signing in with nothing but an address: the address first, then the six digits that were mailed there. */
import { useLayoutEffect, useState, type FormEvent } from 'react';

import { staticPath } from '../../shared/static-pages';
import { ask, CallError } from '../app/client';
import { useLocale } from '../app/words';
import { Button } from '../ui';
import { CodeStep } from './CodeStep';
import {
  keepRequests,
  keptRequests,
  live,
  secondsToResend,
  type ICodeRequest,
} from './code-requests';
import './sign-in.css';
import { ContactLink, Filled, useSiteWords, wrongOf, type TWrong } from './words';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const sameAddress = (email: string) => {
  const address = email.toLowerCase();
  return (request: ICodeRequest) => request.email.toLowerCase() === address;
};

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
  const [requests, setRequests] = useState<readonly ICodeRequest[]>([]);
  /** The address whose digits are being typed. */
  const [entering, setEntering] = useState<string>();
  const [email, setEmail] = useState('');
  const [wrong, setWrong] = useState<TWrong>();
  const [pending, setPending] = useState(false);

  const change = (next: readonly ICodeRequest[]) => {
    setRequests(next);
    keepRequests(next);
  };
  // Not at the first render, which has to be the page as it was built ahead.
  useLayoutEffect(() => {
    const kept = resumes ? keptRequests() : [];
    if (!kept[0]) return;
    setRequests(kept);
    setEmail(kept[0].email);
    setEntering(kept[0].email);
  }, [resumes]);

  const send = async (address: string) => {
    const { requestId } = await ask<{ requestId: string }>('POST', '/session/code', {
      body: { email: address, locale },
    });
    change([{ email: address, requestId, askedAt: Date.now() }, ...live(requests)]);
    setEntering(address);
  };
  const start = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!EMAIL_SHAPE.test(address)) return setWrong('email');
    setWrong(undefined);
    // Asking again within the minute brings no second mail, so the digits under way are the ones to type.
    const known = requests.length > 0 ? requests : keptRequests();
    const newest = known.find(sameAddress(address));
    if (newest && secondsToResend(newest.askedAt) > 0) {
      change(known);
      return setEntering(address);
    }
    setPending(true);
    try {
      await send(address);
    } catch (error) {
      const code = wrongOf(error);
      setWrong(error instanceof CallError && error.code === 'invalid' ? 'email' : code);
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
        requests={requests.filter(sameAddress(entering))}
        onOver={(requestId) =>
          setRequests((before) => {
            const left = before.filter((request) => request.requestId !== requestId);
            keepRequests(left);
            return left;
          })
        }
        onAgain={() => send(entering)}
        onOther={() => {
          keepRequests([]);
          setEntering(undefined);
        }}
        onSignedIn={(isNew) => {
          keepRequests([]);
          onSignedIn(isNew);
        }}
      />
    );
  const said = wrong ? signIn.wrong[wrong] : undefined;
  return (
    <form className="sign-in" noValidate onSubmit={(event) => void start(event)}>
      <div className="sign-in-address">
        <input
          className="input"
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
