import { ProductTheme } from '@robota-sdk/product-design';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';

import type { TLocale } from '../../shared/contract';
import { staticPath } from '../../shared/static-pages';
import { pickLocale, readStored, writeStored } from '../locale';
import en from '../messages/en.json?site';
import ko from '../messages/ko.json?site';
import { createWords, useWords, WordsContext } from '../words';
import { Landing } from './Landing';
import { Link } from './Link';
import { SiteContext } from './context';
import { Footer, Header } from './Frame';
import { readdress, readRoute, useAddress, type TRoute } from './router';

type TLegalPage = ComponentType<{ name: 'terms' | 'privacy' }>;

const LANGUAGE_KEY = 'desk-language';
const MESSAGES = { en, ko };

// The front page is what most people open first; the rest arrives when it is asked for.
const OwnerApp = lazy(() => import('./app/OwnerApp'));
const LazyLegalPage = lazy(() => import('./LegalPage'));

/** The language the page opens in, as the address, an earlier choice and the browser say. */
export const openingLocale = (path: string, search: string, saved: string | null) =>
  pickLocale({ search, path, saved, browser: navigator.languages });
export const savedLocale = () => readStored('local', LANGUAGE_KEY);

interface ISiteProps {
  /** The legal pages' component, given where a page is rendered at once and cannot wait for it. */
  LegalPage?: TLegalPage;
}

export function Site({ LegalPage = LazyLegalPage }: ISiteProps) {
  const { path, search } = useAddress();
  const route = useMemo(() => readRoute(path), [path]);
  const [saved, setSaved] = useState(savedLocale);
  const locale = openingLocale(path, search, saved);
  const words = useMemo(() => createWords(locale, MESSAGES[locale]), [locale]);

  const chooseLocale = useCallback(
    (next: TLocale) => {
      writeStored('local', LANGUAGE_KEY, next);
      setSaved(next);
      const { page } = readRoute(location.pathname);
      // A public page has an address for each language, so the one that is shared says which.
      if (page === 'landing' || page === 'terms' || page === 'privacy')
        return readdress(staticPath(page, next));
      const asked = new URLSearchParams(location.search);
      asked.delete('lang');
      readdress(`${location.pathname}${asked.size > 0 ? `?${asked}` : ''}`);
    },
    [setSaved],
  );
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const site = useMemo(
    () => ({
      chooseLocale,
      languageNames: { en: en.common.thisLanguage, ko: ko.common.thisLanguage },
    }),
    [chooseLocale],
  );
  return (
    <ProductTheme>
      <WordsContext value={words}>
        <SiteContext value={site}>
          <a className="skip" href="#content">
            {words.t('site.skip')}
          </a>
          <Suspense fallback={<Waiting />}>
            <Page route={route} path={path} LegalPage={LegalPage} />
          </Suspense>
        </SiteContext>
      </WordsContext>
    </ProductTheme>
  );
}

interface IPageProps {
  route: TRoute;
  path: string;
  LegalPage: TLegalPage;
}

function Page({ route, path, LegalPage }: IPageProps) {
  const { t } = useWords();
  const before = useRef(path);
  // A new page starts at its top, with the focus where reading starts.
  useEffect(() => {
    if (before.current === path) return;
    before.current = path;
    window.scrollTo(0, 0);
    document.getElementById('content')?.focus({ preventScroll: true });
  }, [path]);
  const title = route.page === 'landing' || route.page === 'missing' ? t('site.title') : undefined;
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  switch (route.page) {
    case 'landing':
      return (
        <Public>
          <Landing />
        </Public>
      );
    case 'terms':
    case 'privacy':
      return (
        <Public>
          <LegalPage name={route.page} />
        </Public>
      );
    case 'missing':
      return (
        <Public>
          <main id="content" tabIndex={-1} className="page narrow blank">
            <h1>{t('site.missingTitle')}</h1>
            <p>{t('site.missingText')}</p>
            <p>
              <Link href="/">{t('site.missingLink')}</Link>
            </p>
          </main>
        </Public>
      );
    default:
      return <OwnerApp route={route} />;
  }
}

function Public({ children }: { children: ReactNode }) {
  return (
    <>
      <Header />
      {children}
      <Footer />
    </>
  );
}

function Waiting() {
  const { t } = useWords();
  return (
    <p className="waiting" role="status">
      {t('common.loading')}
    </p>
  );
}
