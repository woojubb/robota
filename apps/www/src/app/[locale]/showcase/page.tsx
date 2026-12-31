import { Check } from 'lucide-react';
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
  return getMarketingMetadata(locale === 'ko' ? 'ko' : 'en', 'showcase');
}

export default async function ShowcasePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('showcase');

  const projects = t.raw('projects') as Array<{
    name: string;
    description: string;
    highlights: string[];
  }>;
  const submitRequirements = t.raw('submitRequirements') as string[];

  return (
    <GuidePage locale={locale} page="showcase" title={t('title')} description={t('description')}>
      <GuideSection title={t('featuredTitle')}>
        {projects.map((project) => (
          <section key={project.name}>
            <h3>{project.name}</h3>
            <p>{project.description}</p>
            <ul className="guide-highlights">
              {project.highlights.map((item) => (
                <li key={item}><Check size={16} aria-hidden="true" />{item}</li>
              ))}
            </ul>
            <GuideAction primary href="__PROJECT_REPOSITORY_URL__/tree/main/packages/agent-cli" label={t('sourceLink')} />
          </section>
        ))}
      </GuideSection>

      <GuideSection title={t('submitTitle')}>
        <p>
          {t.rich('submitDescription', {
            repository: (chunks) => (
              <a href="__PROJECT_REPOSITORY_URL__" target="_blank" rel="noopener noreferrer">{chunks}</a>
            ),
          })}
        </p>
        <ul className="guide-list">
          {submitRequirements.map((requirement) => <li key={requirement}>{requirement}</li>)}
        </ul>
        <GuideAction href="__PROJECT_REPOSITORY_URL__/pulls" label={t('submitButton')} />
      </GuideSection>
    </GuidePage>
  );
}
