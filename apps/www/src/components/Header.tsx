'use client';

import { ArrowUpRight, Globe, Menu, X } from 'lucide-react';
import { ProductMark } from '@robota-sdk/product-design';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { productPublicConfig } from '@/lib/product-config.generated';
import { getMarketingLocaleUrl, hostedProducts, marketingPath, type MarketingLocale } from '@/lib/marketing';
import enMessages from '@/messages/en.json';
import koMessages from '@/messages/ko.json';

/** The language switch is labelled in the language it switches to, so its reader can find it. */
const switchLabels: Record<MarketingLocale, string> = {
  en: enMessages.common.a11y.switchToThisLanguage,
  ko: koMessages.common.a11y.switchToThisLanguage,
};

export function Header() {
  const t = useTranslations('common');
  const requestedLocale = useLocale();
  const locale: MarketingLocale = requestedLocale === 'ko' ? 'ko' : 'en';
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const mobileNav = useRef<HTMLElement>(null);
  const docsUrl = productPublicConfig.identity.docsUrl?.replace(/\/+$/u, '');
  const repoUrl = productPublicConfig.identity.repositoryUrl?.replace(/\/+$/u, '');
  const otherLocale: MarketingLocale = locale === 'en' ? 'ko' : 'en';
  const otherLocaleHref = getMarketingLocaleUrl(pathname, otherLocale);

  useEffect(() => {
    if (!menuOpen) return;
    mobileNav.current?.querySelector<HTMLAnchorElement>('a')?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const products = hostedProducts(locale);
  const links: { href: string; label: string; language?: MarketingLocale; className?: string }[] = [
    ...(products ? [
      { ...products.console, label: t('nav.englishOnly', { name: 'Console' }), className: 'site-product-link' },
      { ...products.desk, label: 'Desk', className: 'site-product-link' },
    ] : []),
    ...(docsUrl ? [
      { href: `${docsUrl}/en/guide/sdk/`, label: t('nav.sdk') },
      { href: `${docsUrl}/${locale}/getting-started/`, label: t('nav.cli') },
    ] : []),
    { href: marketingPath(locale, 'compare'), label: t('nav.whyProduct') },
    { href: marketingPath(locale, 'showcase'), label: t('nav.showcase') },
    { href: marketingPath(locale, 'roadmap'), label: t('nav.roadmap') },
  ];
  const navigation = links.map(({ href, label, language, className }) => (
    <a key={href} href={href} hrefLang={language} aria-current={pathname === href ? 'page' : undefined} className={className} onClick={() => setMenuOpen(false)}>
      {label}<ArrowUpRight aria-hidden="true" size={16} />
    </a>
  ));

  return (
    <header className="site-header">
      <div className="site-width site-header-inner">
        <a href={marketingPath(locale)} className="site-brand" aria-label={`${productPublicConfig.identity.displayName} — ${t('a11y.home')}`}>
          <ProductMark className="site-brand-mark" />
          <span>{productPublicConfig.identity.displayName}</span>
        </a>

        <nav className="site-desktop-nav" aria-label={t('a11y.mainNavigation')}>
          {navigation}
        </nav>

        <div className="site-header-actions">
          <a className="site-language" href={otherLocaleHref} hrefLang={otherLocale} lang={otherLocale} aria-label={switchLabels[otherLocale]}><Globe size={16} aria-hidden="true" />{t(`lang.${otherLocale}`)}</a>
          {repoUrl && <a className="site-repo-link" href={repoUrl}>{t('nav.github')} <ArrowUpRight aria-hidden="true" size={16} /></a>}
          <button
            ref={menuButton}
            className="site-menu-toggle"
            type="button"
            aria-controls="site-mobile-navigation"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? t('a11y.closeMenu') : t('a11y.openMenu')}
            onClick={() => setMenuOpen((value) => !value)}
          >{menuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}</button>
        </div>
      </div>
      <nav
        ref={mobileNav}
        className="site-width site-mobile-nav"
        id="site-mobile-navigation"
        aria-label={t('a11y.mobileNavigation')}
        hidden={!menuOpen}
      >
        {navigation}
        {repoUrl && <a href={repoUrl} onClick={() => setMenuOpen(false)}>{t('nav.github')}<ArrowUpRight aria-hidden="true" size={16} /></a>}
      </nav>
    </header>
  );
}
