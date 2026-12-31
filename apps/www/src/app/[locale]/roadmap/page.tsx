import { ArrowDown, ArrowUp, ArrowUpRight, Check, ChevronDown, Cloud, Layers, Terminal } from 'lucide-react';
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

// A topic keeps its evidence and public fragment even if its priority or product area changes.
type TopicId = keyof typeof import('../../../messages/en.json').roadmap.topics;
type Entry = [id: TopicId, area: (typeof areas)[number], reference: string];
const [development, apps, platform] = areas;
const horizons: { id: 'now' | 'next' | 'explore'; entries: Entry[] }[] = [
  {
    id: 'now',
    entries: [
      ['browser-host', apps, source('apps/agent-server/cloudflare/browser.ts')],
      ['failure-replay', development, source('packages/agent-provider-replay/docs/SPEC.md')],
      ['rehearsal', platform, source('packages/agent-platform-robota/src/testing/index.ts')],
      ['browser-handoff', apps, evidence('isolated per-task browser sessions')],
      ['resume', development, source('packages/agent-session/docs/SPEC.md')],
      ['search-capacity', platform, evidence('live model and search throughput')],
    ],
  },
  {
    id: 'next',
    entries: [
      ['project-memory', apps, source('apps/assistant/src/server/memory/choose.ts')],
      ['compare-solutions', development, source('packages/agent-product/src/command/fork/fork-command.ts')],
      ['compare-models', platform, source('packages/agent-framework/src/evals/runner.ts')],
      ['artifacts', apps, source('apps/assistant/src/shared/contract/thread.ts')],
      ['restore-files', development, source('packages/agent-product/src/command/rewind/rewind-command.ts')],
      ['agent-versions', platform, source('packages/agent-platform-robota/src/agent-profile.ts')],
      ['guided-research', apps, source('apps/assistant/docs/SPEC.md')],
      ['release-checks', development, source('examples/capabilities/agent-eval/README.md')],
      ['approvals', platform, source('packages/agent-platform-robota/docs/SPEC.md')],
    ],
  },
  {
    id: 'explore',
    entries: [
      ['workflows', apps, source('packages/agent-product/src/command/skills/skills-command.ts')],
      ['screen-evidence', development, source('packages/agent-cli/src/goal/goal-pull-request.ts')],
      ['portable-agents', platform, source('docker/agent-paas/README.md')],
      ['briefings', apps, discussions],
      ['repair', development, evidence('through verified coding cycles')],
      ['audit', platform, source('packages/agent-telemetry-otel/docs/SPEC.md')],
    ],
  },
];
const topics = horizons.flatMap(({ entries }) => entries);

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
      <div className="roadmap site-width">
        <header className="map-intro">
          <h1 className="site-title">{t('title')}</h1>
          <p className="site-lead">{t('intro')}</p>
          <div className="map-review">
            <span>{t('scope', { count: topics.length })}</span>
            <time dateTime={reviewedOn}>{t('reviewed', { date })}</time>
            <p>{t('timing')}</p>
          </div>
          <RouteMap />
        </header>

        <div className="map-toolbar">
          <fieldset id="priorities" tabIndex={-1}>
            <legend className="sr-only">{t('filter')}</legend>
            {(['all', ...areas.map(({ id }) => id)] as const).map((area) => (
              <label key={area}>
                <input className="sr-only" type="radio" name="area" value={area} defaultChecked={area === 'all'} />
                {t(`areas.${area}`)}
                <span>{area === 'all' ? topics.length : topics.filter(([, entry]) => entry.id === area).length}</span>
              </label>
            ))}
          </fieldset>
          <nav className="map-jumps" aria-label={t('jump')}>
            {horizons.map(({ id }) => (
              <a key={id} href={`#${id}`}>{t(`${id}.title`)} <ArrowDown aria-hidden="true" size={14} /></a>
            ))}
            <a href="#activity">{t('progress.heading')} <ArrowDown aria-hidden="true" size={14} /></a>
          </nav>
        </div>

        <div className="map-board">
          {horizons.map(({ id, entries }) => (
            <section key={id} className="map-lane" aria-labelledby={id} data-horizon={id}>
              <header>
                <h2 id={id} tabIndex={-1}>{t(`${id}.title`)}</h2>
                <p>{t(`${id}.caption`)}</p>
              </header>
              <div className="map-topics">
                {entries.map(([topic, { id: area, Icon }, link]) => (
                  <details key={topic} id={topic} className="map-topic" data-area={area}>
                    <summary>
                      <span className="map-subject">
                        <strong>{t(`topics.${topic}.title`)}</strong>
                        <span className="map-why">{t(`topics.${topic}.why`)}</span>
                      </span>
                      <span className="map-facts">
                        <span className="map-topic-area">
                          <Icon aria-hidden="true" size={16} />
                          {t(`areas.${area}`)}
                        </span>
                        {activity(topic)}
                      </span>
                      <ChevronDown className="map-toggle" aria-hidden="true" size={18} />
                    </summary>
                    <div className="map-evidence">
                      <strong>{t(`${id}.detail`)}</strong>
                      <p>{t(`topics.${topic}.check`)}</p>
                      {reference(link, t(`topics.${topic}.link`))}
                      {changes(topic)}
                    </div>
                  </details>
                ))}
              </div>
              <a className="map-back" href="#priorities">{t('back')} <ArrowUp aria-hidden="true" size={14} /></a>
            </section>
          ))}
        </div>

        <aside id="activity" tabIndex={-1} className="map-record" aria-label={t('progress.heading')}>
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
