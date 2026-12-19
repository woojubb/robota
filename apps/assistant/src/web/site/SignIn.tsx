import { SignInForm } from './SignInForm';
import { useSession } from './session';
import { useSiteWords } from './words';

/** Signing in as a screen of its own, for somebody who came to the application first. */
export function SignIn({ onSignedIn }: { onSignedIn: (isNew: boolean) => void }) {
  const { brand, frame, signIn } = useSiteWords();
  const closed = useSession()?.signUp === false;
  return (
    <div className="sign-in-screen">
      <a className="sign-in-brand" href="/" aria-label={frame.home}>
        {brand}
      </a>
      <h1>{signIn.title}</h1>
      <p>{signIn.lede}</p>
      <SignInForm resumes closed={closed} onSignedIn={onSignedIn} />
    </div>
  );
}
