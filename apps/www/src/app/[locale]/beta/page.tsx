import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { Metadata } from 'next';
import { GuideAction, GuidePage, GuideSection } from '@/components/GuidePage';
import { getMarketingMetadata } from '@/lib/marketing';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return getMarketingMetadata(locale === 'ko' ? 'ko' : 'en', 'beta');
}

export default async function BetaPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('beta');

  return (
    <GuidePage locale={locale} page="beta" title={t('title')} description={t('description')}>
      <GuideSection title={t('comingSoonTitle')}>
        <p>{t('comingSoonBody')}</p>
        <div className="guide-actions">
          <GuideAction primary href={`__PROJECT_DOCS_URL__/${locale}/getting-started/`} label={t('ctaDocs')} />
          <GuideAction href="__PROJECT_DOCS_URL__/en/guide/sdk/" label={t('ctaSdkDocs')} />
          <GuideAction href="__PROJECT_REPOSITORY_URL__/discussions" label={t('ctaGithub')} />
        </div>
      </GuideSection>
    </GuidePage>
  );
}
