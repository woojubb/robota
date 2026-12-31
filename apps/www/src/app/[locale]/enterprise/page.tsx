import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { Metadata } from 'next';
import { CodeBlock } from '@/components/CodeBlock';
import { homeCopy } from '@/components/homeCopy';
import { GuideAction, GuidePage, GuideSection } from '@/components/GuidePage';
import { getMarketingMetadata } from '@/lib/marketing';

const localProvider = `import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';

const provider = new OpenAIProvider({
  apiKey: 'local',
  baseURL: 'http://your-internal-gateway/v1',
  defaultModel: 'your-loaded-model-id',
});`;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return getMarketingMetadata(locale === 'ko' ? 'ko' : 'en', 'enterprise');
}

export default async function EnterprisePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('enterprise');

  const labels = homeCopy[locale === 'ko' ? 'ko' : 'en'];
  const tableHeaders = t.raw('security.dataHandling.tableHeaders') as string[];
  const dataHandlingRows = t.raw('security.dataHandling.rows') as string[][];
  const onPremisesItems = t.raw('security.onPremises.items') as Array<{
    name: string;
    body: string;
  }>;
  const securityHighlights = t.raw('security.highlights') as Array<{
    title: string;
    body: string;
  }>;
  const faqItems = t.raw('faq.items') as Array<{ q: string; a: string }>;

  return (
    <GuidePage locale={locale} page="enterprise" title={t('title')} description={t('description')}>
      <GuideSection title={t('contact.title')}>
        <p>{t('contact.description')}</p>
        <div className="guide-actions">
          <GuideAction primary href="__PROJECT_REPOSITORY_URL__/discussions" label={t('contact.githubDiscussions')} />
          <GuideAction href="__PROJECT_REPOSITORY_URL__/blob/main/LICENSING.md" label={t('contact.licensingTerms')} />
        </div>
      </GuideSection>
      <GuideSection title={t('security.title')}>
        <section>
          <h3 id="data-handling">{t('security.dataHandling.title')}</h3>
          <p>
            {t('security.dataHandling.description')}{' '}
            <strong>{t('security.dataHandling.highlight')}</strong>{' '}
            {t('security.dataHandling.descriptionSuffix')}
          </p>
          <table className="guide-table" aria-labelledby="data-handling">
            <thead>
              <tr>{tableHeaders.map((header) => <th key={header} scope="col">{header}</th>)}</tr>
            </thead>
            <tbody>
              {dataHandlingRows.map(([type, destination]) => (
                <tr key={type}>
                  <th scope="row">{type}</th>
                  <td>{destination}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section>
          <h3>{t('security.onPremises.title')}</h3>
          <p>{t('security.onPremises.description')}</p>
          <dl className="guide-options">
            {onPremisesItems.map((item) => (
              <div key={item.name}>
                <dt>{item.name}</dt>
                <dd>{item.body}</dd>
              </div>
            ))}
          </dl>
          <CodeBlock
            code={localProvider}
            label="TypeScript"
            copyLabel={labels.copy}
            copiedLabel={labels.copied}
            failureLabel={labels.copyFailed}
          />
        </section>
        <dl className="guide-options">
          {securityHighlights.map((item) => (
            <div key={item.title}>
              <dt>{item.title}</dt>
              <dd>{item.body}</dd>
            </div>
          ))}
        </dl>
      </GuideSection>

      <GuideSection title={t('faq.title')}>
        <div className="home-faq-list">
          {faqItems.map((item) => (
            <details key={item.q}>
              <summary>{item.q}</summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </GuideSection>
    </GuidePage>
  );
}
