import { ProductMark } from '@robota-sdk/product-design';

import { Flight } from '../ui/Flight';
import { SignInForm } from './SignInForm';
import { useSession } from './session';
import { Filled, useSiteWords } from './words';

const VISITOR_SERVICE = 'frontdesk.robota.io';

/** Signing in as a screen of its own, for somebody who came to the application first. */
export function SignIn({ onSignedIn }: { onSignedIn: (isNew: boolean) => void }) {
  const { brand, frame, signIn, hero } = useSiteWords();
  const closed = useSession()?.signUp === false;
  return (
    <main className="sign-in-screen">
      <aside>
        <a className="sign-in-brand" href="/" aria-label={frame.home}>
          <ProductMark />
          {brand}
        </a>
        <Flight />
        <p className="sign-in-promise">
          {hero.title.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </p>
      </aside>
      <section>
        <h1>{signIn.title}</h1>
        <p>{signIn.lede}</p>
        <SignInForm resumes closed={closed} onSignedIn={onSignedIn} />
        {/* It lived at this address before, and its owners still come here with old bookmarks and mails. */}
        <p className="sign-in-visitors">
          <Filled
            text={signIn.visitors}
            parts={{ address: <a href={`https://${VISITOR_SERVICE}/app`}>{VISITOR_SERVICE}</a> }}
          />
        </p>
      </section>
    </main>
  );
}
