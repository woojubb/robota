'use client';

import { ProductMark } from '@robota-sdk/product-design';
import { useLocale, useTranslations } from 'next-intl';
import { productPublicConfig } from '@/lib/product-config.generated';
import { hostedProducts, marketingPath, type MarketingLocale } from '@/lib/marketing';
import { InternalLink } from './ui';

export function Footer() {
  const t = useTranslations('common');
  const locale: MarketingLocale = useLocale() === 'ko' ? 'ko' : 'en';
  const products = hostedProducts(locale);
  const { displayName, docsUrl, repositoryUrl } = productPublicConfig.identity;
  const docs = docsUrl?.replace(/\/+$/u, '');
  const repo = repositoryUrl?.replace(/\/+$/u, '');
  const developerLinks = [
    { label: t('footer.links.documentation'), href: docs && `${docs}/${locale}/` },
    { label: t('footer.links.sdkGuide'), href: docs && `${docs}/en/guide/sdk/` },
    { label: t('footer.links.cliGuide'), href: docs && `${docs}/${locale}/getting-started/` },
    { label: t('footer.links.github'), href: repo },
    { label: t('footer.links.npm'), href: 'https://www.npmjs.com/package/@robota-sdk/agent-framework' },
  ];

  return (
    <footer className="site-footer">
      <div className="site-width site-footer-grid">
        <div className="site-footer-brand">
          <strong><ProductMark size={28} />{displayName}</strong>
          <p>{t('footer.tagline')}</p>
          <small>{t('footer.copyright')}</small>
        </div>
        <section>
          <h2>{t('footer.product')}</h2>
          <ul>
            {products && [products.console, products.desk].map(({ href, language, name }) => (
              <li key={href}>
                <a href={href} hrefLang={language}>
                  {language === locale ? name : t('nav.englishOnly', { name })}
                </a>
              </li>
            ))}
            <li><InternalLink href={marketingPath(locale, 'beta')}>{t('footer.links.beta')}</InternalLink></li>
            <li><InternalLink href={marketingPath(locale, 'compare')}>{t('footer.links.whyProduct')}</InternalLink></li>
            <li><InternalLink href={marketingPath(locale, 'showcase')}>{t('footer.links.showcase')}</InternalLink></li>
            <li><InternalLink href={marketingPath(locale, 'roadmap')}>{t('footer.links.roadmap')}</InternalLink></li>
          </ul>
        </section>
        <section>
          <h2>{t('footer.developers')}</h2>
          <ul>
            {developerLinks.map(({ href, label }) => href && (
              <li key={href}><a href={href} target="_blank" rel="noopener noreferrer">{label}</a></li>
            ))}
          </ul>
        </section>
        <section>
          <h2>{t('footer.company')}</h2>
          <ul>
            <li><InternalLink href={marketingPath(locale, 'enterprise')}>{t('footer.links.enterprise')}</InternalLink></li>
            {repo && <>
              <li><a href={`${repo}/discussions`} target="_blank" rel="noopener noreferrer">{t('footer.links.githubDiscussions')}</a></li>
              <li><a href={`${repo}/issues`} target="_blank" rel="noopener noreferrer">{t('footer.links.issues')}</a></li>
            </>}
          </ul>
        </section>
      </div>
    </footer>
  );
}
