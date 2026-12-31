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
  return getMarketingMetadata(locale === 'ko' ? 'ko' : 'en', 'compare');
}

export default async function ComparePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('compare');
  const differentiatorItems = t.raw('differentiators.items') as Array<{
    title: string;
    body: string;
  }>;

  return (
    <GuidePage locale={locale} page="compare" title={t('title')} description={t('description')}>
      <GuideSection title={t('differentiators.title')}>
        <div className="guide-sequence">
          {differentiatorItems.map((item) => (
            <section key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </section>
          ))}
        </div>
        <div className="guide-sources">
          <a href="__PROJECT_DOCS_URL__/en/guide/providers/" target="_blank" rel="noopener noreferrer">
            {t('proofLinks.providers')}
          </a>
          <a href="__PROJECT_DOCS_URL__/en/guide/local-llm/" target="_blank" rel="noopener noreferrer">
            {t('proofLinks.local')}
          </a>
          <a href="__PROJECT_REPOSITORY_URL__/blob/main/LICENSING.md" target="_blank" rel="noopener noreferrer">
            {t('proofLinks.license')}
          </a>
        </div>
        <GuideAction primary href={`__PROJECT_DOCS_URL__/${locale}/getting-started/`} label={t('tryButton')} />
      </GuideSection>
    </GuidePage>
  );
}
