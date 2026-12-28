/** The page of a signed-in person, and the way to it: is there a session, and what does it hold. */
import { Action } from '@robota-sdk/product-design';
import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';

import { LOCALES, type ISessionView, type IStart, type TLocale } from '../../shared/contract';
import { words } from '../messages/app';
import { settle } from '../push/browser';
import { SignIn } from '../site';
import './app.css';
import { startOver } from './address';
import { ask, callAs, failureOf, readStart } from './client';
import { SignedIn } from './SignedIn';
import { fill, LocaleContext, useWords } from './words';

/** Something that is there in a moment needs no words about it. */
const SAY_LOADING_AFTER_MS = 600;

/** Korean where a browser names no language at all, English where it names only others. */
export function localeOf(languages: readonly string[]): TLocale {
  const named = languages.map((one) => LOCALES.find((locale) => one.startsWith(locale)));
  return named.find((one) => one !== undefined) ?? (languages.length > 0 ? 'en' : 'ko');
}

type TStage =
  | { name: 'asking' }
  | { name: 'signedOut' }
  | { name: 'away'; offline: boolean }
  | { name: 'desk'; start: IStart };

async function findStage(): Promise<TStage> {
  try {
    const { signedIn } = await ask<ISessionView>('GET', '/session');
    return signedIn ? { name: 'desk', start: await readStart() } : { name: 'signedOut' };
  } catch (error) {
    const code = failureOf(error);
    return code === 'signed_out'
      ? { name: 'signedOut' }
      : { name: 'away', offline: code === 'offline' };
  }
}

function Notice({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <main className="notice">
      <h1>{title}</h1>
      <p>{text}</p>
      {children}
    </main>
  );
}

function Loading() {
  const t = useWords(words);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SAY_LOADING_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <main className="notice" role="status">
      {slow ? <p>{t.loading}</p> : null}
    </main>
  );
}

function Broken() {
  const t = useWords(words).broken;
  return (
    <Notice title={t.title} text={t.text}>
      <Action variant="primary" size="lg" label={t.again} onClick={() => location.reload()} />
    </Notice>
  );
}

/** A page that fails to draw one thing still tells the person what to do, instead of staying white. */
class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? <Broken /> : this.props.children;
  }
}

function Stages() {
  const t = useWords(words);
  const [stage, setStage] = useState<TStage>({ name: 'asking' });
  const signedOut = useCallback(() => setStage({ name: 'signedOut' }), []);
  const open = useCallback(async () => {
    const found = await findStage();
    setStage(found);
    if (found.name !== 'desk') return;
    const { person, pushKey } = found.start;
    // Notifications that cannot be put in order now are looked at again with the next start.
    await settle({ person, pushKey, call: callAs(person) }).catch(() => undefined);
  }, []);
  useEffect(() => void open(), [open]);
  // Once SignedIn takes the first snapshot, only its live view should retain temporary images.
  useEffect(() => {
    if (stage.name === 'desk' && stage.start.browser)
      setStage((current) =>
        current === stage ? { ...stage, start: { ...stage.start, browser: undefined } } : current,
      );
  }, [stage]);
  // Before the page is seen: one that says there is no connection already waits for it to come back.
  useLayoutEffect(() => {
    if (stage.name === 'desk') return undefined;
    document.title = fill(t.title, { screen: t.signIn, name: t.name });
    if (stage.name !== 'away') return undefined;
    addEventListener('online', open);
    addEventListener('focus', open);
    return () => {
      removeEventListener('online', open);
      removeEventListener('focus', open);
    };
  }, [stage, open, t]);

  if (stage.name === 'asking') return <Loading />;
  if (stage.name === 'desk')
    return <SignedIn key={stage.start.person} start={stage.start} onSignedOut={signedOut} />;
  if (stage.name === 'signedOut') {
    const signedIn = (isNew: boolean) => {
      if (isNew) startOver();
      void open();
    };
    return <SignIn onSignedIn={signedIn} />;
  }
  const said = stage.offline ? t.unreachable : t.unavailable;
  return (
    <Notice title={said.title} text={said.text}>
      <Action variant="primary" size="lg" label={t.unreachable.again} onClick={open} />
    </Notice>
  );
}

export function App() {
  const [locale] = useState(() => localeOf(navigator.languages));
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <LocaleContext value={locale}>
      <Guard>
        <Stages />
      </Guard>
    </LocaleContext>
  );
}
