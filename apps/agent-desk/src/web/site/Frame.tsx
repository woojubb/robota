import { ProductMark } from '@robota-sdk/product-design';
import type { ReactNode } from 'react';

import { LOCALES, type TLocale } from '../../shared/contract';
import { staticPath } from '../../shared/static-pages';
import { useWords } from '../words';
import { isPlainClick, Link } from './Link';
import { useSite } from './context';
import { readRoute, useAddress } from './router';

export const CONTACT = 'contact@robota.io';
const PLATFORM_URL = 'https://console.robota.io';
/** Where the landing page says what one gets, for the link to it from every public page. */
export const PLAN_ID = 'plan';
const planPath = (locale: TLocale) => `${staticPath('landing', locale)}#${PLAN_ID}`;

export function Languages() {
  const { locale, t } = useWords();
  const { chooseLocale, languageNames } = useSite();
  const { path } = useAddress();
  const { page } = readRoute(path);
  // Real links, so the other language is there for a search engine and before any script runs.
  const address = (name: TLocale) =>
    page === 'landing' || page === 'terms' || page === 'privacy'
      ? staticPath(page, name)
      : `${path}?lang=${name}`;
  return (
    <span className="languages" role="group" aria-label={t('common.language')}>
      {LOCALES.filter((name) => name !== locale).map((name) => (
        <a
          key={name}
          href={address(name)}
          lang={name}
          hrefLang={name}
          onClick={(event) => {
            if (!isPlainClick(event)) return;
            event.preventDefault();
            chooseLocale(name);
          }}
        >
          {languageNames[name]}
        </a>
      ))}
    </span>
  );
}

export function Brand() {
  const { t } = useWords();
  return (
    <Link className="brand" href="/" lang="en">
      <ProductMark />
      <span>{t('common.brand')}</span>
    </Link>
  );
}

/** The bar on every page; what it links to depends on where the person is. */
export function Header({ children }: { children?: ReactNode }) {
  const { t, locale } = useWords();
  return (
    <header className="site-head" data-owner={children ? true : undefined}>
      <div className="page">
        <Brand />
        <nav>
          <Languages />
          {children ?? (
            <>
              <a className="wide" href={planPath(locale)}>
                {t('site.pricing')}
              </a>
              <Link href="/app">{t('site.agents')}</Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

export function Footer() {
  const { t, locale } = useWords();
  return (
    <footer className="site-foot">
      <div className="page">
        <a href={planPath(locale)}>{t('site.pricing')}</a>
        <Link href={staticPath('terms', locale)}>{t('common.terms')}</Link>
        <Link href={staticPath('privacy', locale)}>{t('common.privacy')}</Link>
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
        <a className="platform" href={PLATFORM_URL}>
          {t('site.platform')}
        </a>
      </div>
    </footer>
  );
}
