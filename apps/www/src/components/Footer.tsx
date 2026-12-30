'use client';

import { InternalLink } from './ui';
import { useLocale, useTranslations } from 'next-intl';
import { hostedProducts } from '@/lib/hostedProducts';
import { productPublicConfig } from '@/lib/product-config.generated';
import { marketingPath, type MarketingLocale } from '@/lib/marketing';

export function Footer() {
  const t = useTranslations('common');
  const locale: MarketingLocale = useLocale() === 'ko' ? 'ko' : 'en';
  const products = hostedProducts(locale);
  const docsUrl = productPublicConfig.identity.docsUrl?.replace(/\/+$/u, '');
  const externalLinks = [
    docsUrl && {
      key: 'documentation',
      href: `${docsUrl}/${locale}/`,
    },
    docsUrl && {
      key: 'sdkGuide',
      href: `${docsUrl}/en/guide/sdk/`,
    },
    docsUrl && {
      key: 'cliGuide',
      href: `${docsUrl}/${locale}/getting-started/`,
    },
    productPublicConfig.identity.repositoryUrl && {
      key: 'github',
      href: productPublicConfig.identity.repositoryUrl,
    },
  ].filter((link): link is { key: string; href: string } => Boolean(link));

  return (
    <footer className="border-t border-[var(--border)] bg-[var(--background)]">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-10">
        <div className="site-footer-grid grid grid-cols-2 gap-8 md:grid-cols-4">
          <div className="col-span-2 md:col-span-1">
            <p className="text-lg font-bold text-[var(--foreground)]">
              {productPublicConfig.identity.displayName}
            </p>
            <p className="mt-2 text-sm text-[var(--muted-foreground)]">{t('footer.tagline')}</p>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              {t('footer.product')}
            </p>
            <ul className="mt-3 space-y-2">
              {products && [products.console, products.desk].map(({ href, language, name }) => (
                <li key={href}>
                  <a
                    href={href}
                    hrefLang={language}
                    className="inline-flex min-h-[44px] items-center text-sm font-semibold text-[var(--foreground)] hover:underline"
                  >
                    {language === locale ? name : t('nav.englishOnly', { name })}
                  </a>
                </li>
              ))}
              <li>
                <InternalLink
                  href={marketingPath(locale, 'compare')}
                  className="inline-flex min-h-[44px] items-center text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                >
                  {t('footer.links.whyProduct')}
                </InternalLink>
              </li>
              <li>
                <InternalLink
                  href={marketingPath(locale, 'showcase')}
                  className="inline-flex min-h-[44px] items-center text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                >
                  {t('footer.links.showcase')}
                </InternalLink>
              </li>
              <li>
                <InternalLink
                  href={marketingPath(locale, 'roadmap')}
                  className="inline-flex min-h-[44px] items-center text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                >
                  {t('footer.links.roadmap')}
                </InternalLink>
              </li>
            </ul>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              {t('footer.developers')}
            </p>
            <ul className="mt-3 space-y-2">
              {[
                ...externalLinks,
                {
                  key: 'npm',
                  href: 'https://www.npmjs.com/package/@robota-sdk/agent-framework',
                },
              ].map(({ key, href }) => (
                <li key={key}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                  >
                    {t(`footer.links.${key}` as Parameters<typeof t>[0])}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              {t('footer.company')}
            </p>
            <ul className="mt-3 space-y-2">
              <li>
                <InternalLink
                  href={marketingPath(locale, 'enterprise')}
                  className="inline-flex min-h-[44px] items-center text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                >
                  {t('footer.links.enterprise')}
                </InternalLink>
              </li>
              {[
                ...(productPublicConfig.identity.repositoryUrl
                  ? [
                      {
                        key: 'githubDiscussions',
                        href: `${productPublicConfig.identity.repositoryUrl}/discussions`,
                      },
                      {
                        key: 'issues',
                        href: `${productPublicConfig.identity.repositoryUrl}/issues`,
                      },
                    ]
                  : []),
              ].map(({ key, href }) => (
                <li key={key}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                  >
                    {t(`footer.links.${key}` as Parameters<typeof t>[0])}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-8 border-t border-[var(--border)] pt-6 flex flex-col sm:flex-row justify-between gap-3">
          <p className="text-xs text-[var(--muted-foreground)]">{t('footer.copyright')}</p>
        </div>
      </div>
    </footer>
  );
}
