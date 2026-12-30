import { ArrowDown, ArrowUpRight, Check, Cloud, Layers, Plus, Terminal } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { MarketingPageSeo } from '@/components/MarketingPageSeo';
import { getMarketingMetadata } from '@/lib/marketing';
import roadmapHistory from '@/roadmap-history.json';
import type { collectHistory } from '../../../../scripts/roadmap-history.mjs';
import { RouteMap } from './RouteMap';
import './roadmap.css';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  return getMarketingMetadata(locale === 'ko' ? 'ko' : 'en', 'roadmap');
}

// Date of the editorial review. Redeploying the site must not make old decisions look new.
const reviewedOn = '2026-12-31';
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

const source = (file: string) => `${repository}/blob/main/${file}`;

const horizons = [
  {
    id: 'now',
    links: {
      development: source('packages/agent-session/docs/SPEC.md'),
      apps: evidence('isolated per-task browser sessions'),
      platform: evidence('live model and search throughput'),
    },
  },
  {
    id: 'next',
    links: {
      development: source('examples/capabilities/agent-eval/README.md'),
      apps: source('apps/assistant/docs/SPEC.md'),
      platform: source('packages/agent-platform-robota/docs/SPEC.md'),
    },
  },
  {
    id: 'explore',
    links: {
      development: evidence('through verified coding cycles'),
      apps: discussions,
      platform: source('packages/agent-telemetry-otel/docs/SPEC.md'),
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

  const snapshot = roadmapHistory.snapshot as ReturnType<typeof collectHistory>;
  const display = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

  function activity(id: string) {
    const topic = snapshot?.topics[id];
    if (!topic || !snapshot) return null;
    const { positions } = topic;
    return (
      <span className="map-activity">
        <svg aria-hidden="true" viewBox={`0 0 ${snapshot.total * 3} 16`} preserveAspectRatio="none">
          <path className="map-baseline" d={`M0 8H${snapshot.total * 3}`} />
          {positions.map((step) => <rect key={step} x={step * 3} width="2" height="16" rx="1" />)}
        </svg>
        {positions.length ? t('progress.count', { count: positions.length }) : t('progress.quiet')}
      </span>
    );
  }

  function changes(id: string) {
    const topic = snapshot?.topics[id];
    if (!topic?.positions.length) return null;
    function changeLink(key: string, change: { date: string; sha: string } | undefined) {
      if (!change) return null;
      return (
        <a className="map-commit" href={`${repository}/commit/${change.sha}`} hrefLang="en">
          <span>{t(`progress.${key}`)}</span>
          <time dateTime={change.date}>{display.format(new Date(change.date))}</time>
          <ArrowUpRight aria-hidden="true" size={15} />
        </a>
      );
    }
    const { code, tests } = topic;
    return (
      <div className="map-changes">
        {code && code.sha === tests?.sha ? changeLink('both', code) : (
          <>{changeLink('code', code)}{changeLink('tests', tests)}</>
        )}
      </div>
    );
  }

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

        <aside className="map-record" aria-label={t('progress.heading')}>
          <div>
            <strong>{snapshot ? t('progress.basis', { total: snapshot.total }) : t('progress.heading')}</strong>
            {snapshot && (
              <a className="map-revision" href={`${repository}/commit/${snapshot.sha}`} hrefLang="en">
                {t('progress.date', { date: display.format(new Date(snapshot.date)) })}
                <code>{snapshot.sha.slice(0, 8)}</code>
                <ArrowUpRight aria-hidden="true" size={15} />
              </a>
            )}
          </div>
          <p>
            {snapshot ? t('progress.method') : t('progress.unavailable')}{' '}
            <a href={source('apps/www/docs/README.md#roadmap-evidence')} hrefLang="en">
              {t('progress.rules')}{locale === 'ko' && <span className="map-language"> {t('english')}</span>}
            </a>
          </p>
        </aside>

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
                    {activity(`${id}.${area}`)}
                  </summary>
                  <div className="map-evidence">
                    <strong>{t(`${id}.detail`)}</strong>
                    <p>{t(`${id}.${area}.check`)}</p>
                    {reference(links[area], t(`${id}.${area}.link`))}
                    {changes(`${id}.${area}`)}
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
