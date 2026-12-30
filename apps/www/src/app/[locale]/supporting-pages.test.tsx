import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import ko from '../../messages/ko.json';

const request = vi.hoisted(() => ({ locale: 'en', snapshot: null as object | null }));
vi.mock('@/roadmap-history.json', () => ({ default: request }));
vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  return {
    setRequestLocale: (locale: string) => {
      request.locale = locale;
    },
    getTranslations: async (namespace: keyof typeof en) =>
      createTranslator({
        locale: request.locale,
        messages: request.locale === 'ko' ? ko : en,
        namespace,
      }),
  };
});

import BetaPage from './beta/page';
import EnterprisePage from './enterprise/page';
import RoadmapPage from './roadmap/page';
import copy from './__fixtures__/supporting-pages-copy.json';
import ShowcasePage from './showcase/page';

// Parse the exported markup without running scripts, using the site's existing browser fixture.
const uiRequire = createRequire(new URL('../../../../../packages/agent-ui-web/package.json', import.meta.url));
const { JSDOM } = uiRequire('jsdom');

function sectionByTitle(page: DocumentFragment, title: string): HTMLElement {
  const section = [...page.querySelectorAll('h2')]
    .find((heading) => heading.textContent?.trim() === title)?.closest('section');
  if (!section) throw new Error(`Missing roadmap section: ${title}`);
  return section;
}

/** None of the phrases may appear, in either language. */
function expectNone(html: string, phrases: readonly string[]): void {
  for (const phrase of phrases) expect(html).not.toContain(phrase);
}

async function markup(
  page: ({ params }: { params: Promise<{ locale: string }> }) => Promise<React.ReactNode>,
  locale: 'en' | 'ko',
): Promise<string> {
  return renderToStaticMarkup(await page({ params: Promise.resolve({ locale }) }));
}

describe.each(['en', 'ko'] as const)('%s supporting content', (locale) => {
  it('offers available public beta paths without a signup promise', async () => {
    const html = await markup(BetaPage, locale);
    expectNone(html, copy.forbidden.signupPromise);
    expect(html).toContain(`__PROJECT_DOCS_URL__/${locale}/getting-started/`);
    expect(html).toContain('__PROJECT_DOCS_URL__/en/guide/sdk/');
  });

  it('presents a working team contact path without invented adoption or support commitments', async () => {
    const html = await markup(EnterprisePage, locale);
    expectNone(html, copy.forbidden.adoptionAndSupportClaims);
    expect(html).not.toMatch(/<a[^>]*>\s*<\/a>/u);
    expectNone(html, copy.forbidden.emailDiscussions);
  });

  it('labels the CLI as a first-party reference with a source link', async () => {
    const html = await markup(ShowcasePage, locale);
    expect(html).toContain('__PROJECT_REPOSITORY_URL__/tree/main/packages/agent-cli');
    expectNone(html, copy.forbidden.brandedTeam);
    expect(html).toContain(copy.required.projectTeam[locale]);
  });

  const roadmap = (locale === 'ko' ? ko : en).roadmap;
  const renderRoadmap = async (): Promise<DocumentFragment> =>
    JSDOM.fragment(await markup(RoadmapPage, locale));

  it('dates the roadmap review and separates beta capabilities from tentative plans', async () => {
    const page = await renderRoadmap();
    expectNone(page.textContent ?? '', [...copy.forbidden.ongoingReviewClaims, 'v1.0.0', 'beta.67']);
    expect(page.querySelector('time')?.dateTime).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(page.textContent).toContain(copy.required.uncommittedTiming[locale]);
    expect(page.textContent).toContain(copy.required.releaseReadiness[locale]);
    const available = sectionByTitle(page, roadmap.available);
    const guides = [...available.querySelectorAll('a[href]')];
    for (const label of Object.values(roadmap.guides)) {
      expect(guides.some((guide) => guide.textContent?.includes(label))).toBe(true);
    }
    expect(available.querySelector('a[href$="/releases"]')?.textContent).toContain(roadmap.releases);
    const feedback = sectionByTitle(page, roadmap.feedback);
    expect(feedback.querySelector('a[href$="/discussions"]')?.textContent).toContain(roadmap.suggest);
    expect(feedback.querySelector('a[href$="/issues"]')?.textContent).toContain(roadmap.issues);
  });

  it('distinguishes missing history from quiet, code and test activity without changing priorities', async () => {
    const unavailable = await renderRoadmap();
    expect(unavailable.textContent).toContain(roadmap.progress.unavailable);
    expect(unavailable.querySelector('.map-activity')).toBeNull();
    const code = { sha: 'a'.repeat(40), date: '2025-04-01' };
    const tests = { sha: 'b'.repeat(40), date: '2025-04-02' };
    request.snapshot = {
      ...tests, total: 3,
      topics: {
        'now.development': { positions: [2, 0], code, tests },
        'now.apps': { positions: [0], code, tests: code },
        'now.platform': { positions: [] },
        'explore.apps': { positions: [2], tests },
      },
    };
    try {
      const page = await renderRoadmap();
      expect(page.querySelector('.map-record a')?.getAttribute('href')).toMatch(`/commit/${tests.sha}`);
      expect(page.querySelector<HTMLTimeElement>('.map-intro time')?.dateTime).toEqual(unavailable.querySelector('time')?.dateTime);
      const topic = (horizon: string, area: string) =>
        page.querySelector(`[data-horizon="${horizon}"] [data-area="${area}"]`)!;
      const session = topic('now', 'development');
      expect(session.querySelectorAll('.map-activity rect').length).toBe(2);
      expect(session.querySelector(`a[href$="/commit/${code.sha}"]`)?.textContent).toContain(roadmap.progress.code);
      expect(session.querySelector(`a[href$="/commit/${tests.sha}"]`)?.textContent).toContain(roadmap.progress.tests);
      expect(topic('now', 'apps').querySelector('.map-commit')?.textContent).toContain(roadmap.progress.both);
      expect(topic('now', 'platform').textContent).toContain(roadmap.progress.quiet);
      expect(topic('explore', 'apps').querySelectorAll('.map-commit').length).toBe(1);
      expect(topic('explore', 'apps').querySelector('.map-commit')?.textContent).toContain(roadmap.progress.tests);
    } finally {
      request.snapshot = null;
    }
  });

  it('offers every area by default with a labeled choice for narrowing the roadmap', async () => {
    const page = await renderRoadmap();
    expect(page.querySelector('fieldset legend')?.textContent).toContain(roadmap.filter);
    const options = [...page.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"][name="area"]')];
    expect(options.filter((option) => option.checked).map((option) => option.value)).toEqual(['all']);
    for (const [value, name] of Object.entries(roadmap.areas)) {
      const option = options.find((radio) => radio.value === value);
      expect(option?.labels?.[0]?.textContent).toContain(name);
    }
  });

  it('shows only the selected area in every horizon without client scripts', async () => {
    const html = await markup(RoadmapPage, locale);
    const css = readFileSync(new URL('./roadmap/roadmap.css', import.meta.url), 'utf8');
    for (const area of Object.keys(roadmap.areas)) {
      const { window } = new JSDOM(`<style>${css}</style>${html}`, {
        url: 'https://example.org/',
      });
      try {
        const document: Document = window.document;
        document.querySelector<HTMLInputElement>(`input[value="${area}"]`)?.click();
        const visible = [...document.querySelectorAll('details')].filter(
          (topic) => window.getComputedStyle(topic).display !== 'none',
        );
        expect(visible.length).toBe(area === 'all' ? 9 : 3);
        if (area !== 'all') {
          for (const topic of visible) expect(topic.dataset.area).toBe(area);
          expect(new Set(visible.map((topic) => topic.closest('section'))).size).toBe(3);
        }
      } finally {
        window.close();
      }
    }
  });

  it('pairs each outcome with its reason, decision criterion and source before hydration', async () => {
    const page = await renderRoadmap();
    for (const horizon of [roadmap.now, roadmap.next, roadmap.explore]) {
      const section = sectionByTitle(page, horizon.title);
      expect(section.textContent).toContain(horizon.caption);
      const cards = [...section.querySelectorAll('details')];
      for (const area of ['development', 'apps', 'platform'] as const) {
        const item = horizon[area];
        const card = cards.find((entry) => entry.querySelector('summary')?.textContent?.includes(item.title));
        const summary = card?.querySelector('summary')?.textContent;
        expect(summary).toContain(roadmap.areas[area]);
        expect(summary).toContain(item.why);
        expect(card?.textContent).toContain(horizon.detail);
        expect(card?.textContent).toContain(item.check);
        const source = card?.querySelector('a[href]');
        expect(source?.textContent).toContain(item.link);
        if (locale === 'ko') expect(source?.textContent).toContain(roadmap.english);
        expect(source?.getAttribute('href')).toMatch(/^(?:https:\/\/|__PROJECT_\w+_URL__\/)\S+/u);
      }
    }
  });
});
