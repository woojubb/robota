/** What stands around every page outside: the name, the other language, the way in, and the small print. */
import { ProductMark, ProductTheme } from '@robota-sdk/product-design';
import type { ReactNode } from 'react';

import { LOCALES } from '../../shared/contract';
import { staticPath, type TStaticPage } from '../../shared/static-pages';
import { useLocale } from '../app/words';
import { Icon } from '../ui';
import { ContactLink, siteWords, useSiteWords } from './words';

export const APP = '/app';

export function Frame({
  page,
  signedIn = false,
  children,
}: {
  page: TStaticPage;
  signedIn?: boolean;
  children: ReactNode;
}) {
  const locale = useLocale();
  const { brand, frame } = useSiteWords();
  const other = LOCALES.find((name) => name !== locale) ?? locale;
  const home = staticPath('landing', locale);
  return (
    <ProductTheme>
      <a className="skip" href="#content">
        {frame.skip}
      </a>
      <header className="top">
        <div className="page">
          <a className="brand" href={home} aria-label={frame.home}>
            <ProductMark />
            {brand}
          </a>
          <nav>
            <a
              href={staticPath(page === 'missing' ? 'landing' : page, other)}
              hrefLang={other}
              lang={other}
            >
              <Icon name="globe" />
              {siteWords[other].frame.thisLanguage}
            </a>
            {/* Both stand in the same place, so the header does not move when it is known which fits. */}
            <a className="pd-action stack" href={APP}>
              <span data-away={signedIn ? '' : undefined}>{frame.signIn}</span>
              <span data-away={signedIn ? undefined : ''}>{frame.open}</span>
            </a>
          </nav>
        </div>
      </header>
      <main id="content" tabIndex={-1}>
        {children}
      </main>
      <footer className="foot">
        <div className="page">
          <p>{frame.by}</p>
          <nav>
            <a href={staticPath('terms', locale)}>{frame.terms}</a>
            <a href={staticPath('privacy', locale)}>{frame.privacy}</a>
            <ContactLink>{frame.contact}</ContactLink>
          </nav>
        </div>
      </footer>
    </ProductTheme>
  );
}
