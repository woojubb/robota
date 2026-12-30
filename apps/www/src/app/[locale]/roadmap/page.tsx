import { ArrowDown, ArrowUpRight, Check, Cloud, Layers, Plus, Terminal } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { MarketingPageSeo } from '@/components/MarketingPageSeo';
import { getMarketingMetadata } from '@/lib/marketing';
import { RouteMap } from './RouteMap';
import './roadmap.css';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  return getMarketingMetadata(locale === 'ko' ? 'ko' : 'en', 'roadmap');
}

// Date of the editorial review. Redeploying the site must not make old decisions look new.
const reviewedOn = '2026-12-30';
const repository = '__PROJECT_REPOSITORY_URL__';
const discussions = `${repository}/discussions`;
const guides = '__PROJECT_DOCS_URL__/en/guide';
const areas = [
  { id: 'development', Icon: Terminal, guide: `${guides}/cli/#autonomous-goals` },
  { id: 'apps', Icon: Layers, guide: `${repository}/blob/main/apps/assistant/docs/SPEC.md` },
  { id: 'platform', Icon: Cloud, guide: `${guides}/hosted-platform/#estimate-monthly-usage` },
] as const;

// Include closed work so that decisions and trial results stay discoverable after a review ends.
function evidence(topic: string) {
  return `${repository}/issues?q=${encodeURIComponent('is:issue in:title "' + topic + '"')}`;
}

const horizons = [
  {
    id: 'now',
    links: {
      development: evidence('Audit all library packages'),
      apps: evidence('isolated per-task browser sessions'),
      platform: evidence('live model and search throughput'),
    },
  },
  {
    id: 'next',
    links: {
      development: evidence('Deferred work across publishing'),
      apps: evidence('personal agent and desktop'),
      platform: `${guides}/hosted-platform/#what-your-service-decides`,
    },
  },
  {
    id: 'explore',
    links: {
      development: evidence('through verified coding cycles'),
      apps: discussions,
      platform: discussions,
    },
  },
] as const;

export default async function RoadmapPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('roadmap');
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(reviewedOn),
  );

  function reference(href: string, label: string) {
    return (
      <a className="map-link" href={href} hrefLang="en">
        {label}
        {locale === 'ko' && <span className="map-language">{t('english')}</span>}
        <ArrowUpRight aria-hidden="true" size={16} />
      </a>
    );
  }

  return (
    <>
      <MarketingPageSeo locale={locale === 'ko' ? 'ko' : 'en'} page="roadmap" />
      <div className="roadmap">
        <header className="map-intro">
          <div>
            <h1>{t('title')}</h1>
            <p>{t('intro')}</p>
            <time dateTime={reviewedOn}>{t('reviewed', { date })}</time>
          </div>
          <RouteMap />
        </header>

        <div className="map-toolbar">
          <fieldset>
            <legend className="sr-only">{t('filter')}</legend>
            {(['all', ...areas.map(({ id }) => id)] as const).map((area) => (
              <label key={area}>
                <input className="sr-only" type="radio" name="area" value={area} defaultChecked={area === 'all'} />
                {t(`areas.${area}`)}
              </label>
            ))}
          </fieldset>
          <p>{t('timing')}</p>
        </div>

        <nav className="map-jumps" aria-label={t('jump')}>
          {horizons.map(({ id }) => (
            <a key={id} href={`#${id}`}>
              {t(`${id}.title`)} <ArrowDown aria-hidden="true" size={14} />
            </a>
          ))}
        </nav>
        <div className="map-board">
          {horizons.map(({ id, links }) => (
            <section key={id} className="map-lane" aria-labelledby={id} data-horizon={id}>
              <h2 id={id} tabIndex={-1}>{t(`${id}.title`)}</h2>
              <p>{t(`${id}.caption`)}</p>
              {areas.map(({ id: area, Icon }) => (
                <details key={area} className="map-topic" data-area={area}>
                  <summary>
                    <span className="map-topic-area">
                      <Icon aria-hidden="true" size={17} />
                      {t(`areas.${area}`)}
                      <Plus className="map-toggle" aria-hidden="true" size={18} />
                    </span>
                    <strong>{t(`${id}.${area}.title`)}</strong>
                    <span className="map-why">{t(`${id}.${area}.why`)}</span>
                  </summary>
                  <div className="map-evidence">
                    <strong>{t(`${id}.detail`)}</strong>
                    <p>{t(`${id}.${area}.check`)}</p>
                    {reference(links[area], t(`${id}.${area}.link`))}
                  </div>
                </details>
              ))}
            </section>
          ))}
        </div>

        <section className="map-available" aria-labelledby="available">
          <div>
            <h2 id="available">{t('available')}</h2>
            <p>{t('current')}</p>
            {reference(`${repository}/releases`, t('releases'))}
          </div>
          <ul>
            {areas.map(({ id, guide }) => (
              <li key={id}>
                <Check aria-hidden="true" size={18} />
                {reference(guide, t(`guides.${id}`))}
              </li>
            ))}
          </ul>
        </section>
        <section className="map-feedback" aria-labelledby="feedback">
          <div>
            <h2 id="feedback">{t('feedback')}</h2>
            <p>{t('request')}</p>
          </div>
          <div>
            {reference(discussions, t('suggest'))}
            {reference(`${repository}/issues`, t('issues'))}
            {reference(`${repository}/blob/main/VISION.md`, t('vision'))}
          </div>
        </section>
      </div>
    </>
  );
}
