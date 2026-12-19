// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { StrictMode } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, LOCALES } from '../../shared/contract';
import { STATIC_PAGES, staticPath } from '../../shared/static-pages';
import shell from '../index.html?raw';
import en from '../messages/en.json';
import ko from '../messages/ko.json';
import LegalPage from '../site/LegalPage';
import { Site } from '../site/Site';
import { renderPage, renderSitemap } from '../static/render';
import { fillShell } from '../static/shell';
import { createWords } from '../words';

const PAGES = STATIC_PAGES.flatMap((page) => LOCALES.map((locale) => ({ page, locale })));

describe('the pages built as complete HTML', () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it.each(PAGES)('$page in $locale is taken over by the script as it is', async (entry) => {
    const { page, locale } = entry;
    history.replaceState(null, '', staticPath(page, locale));
    const container = document.body.appendChild(document.createElement('div'));
    container.innerHTML = renderPage(page, locale).body;
    const before = container.innerHTML;
    const heading = container.querySelector('h1');
    const complaints: unknown[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void complaints.push(args));
    await act(async () => {
      root = hydrateRoot(
        container,
        <StrictMode>
          <Site LegalPage={LegalPage} />
        </StrictMode>,
        { onRecoverableError: (error) => complaints.push(error) },
      );
    });
    expect(complaints).toEqual([]);
    // Only the start of the day changes: a file cannot know the reader's clock.
    const { t, dayClock } = createWords(locale, { en, ko }[locale]);
    const note = (time: string) => t('landing.plan.spent.text', { time });
    expect(container.innerHTML.replace(note(dayClock()), note(t('landing.plan.dayStart')))).toBe(
      before,
    );
    // The very element that was painted stays; nothing was drawn a second time.
    expect(container.querySelector('h1')).toBe(heading);
  });

  it.each(PAGES)('$page in $locale holds nothing the content policy blocks', (entry) => {
    const { head, body } = renderPage(entry.page, entry.locale);
    expect(head + body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/u);
  });

  it('gives what one may ask in a day as the most there is, and says what makes it less', () => {
    for (const [locale, messages] of [
      ['en', en],
      ['ko', ko],
    ] as const) {
      const { body } = renderPage('landing', locale);
      const { agentMessagesPerDay, ownerMessagesPerDay, visitorMessagesPerDay } = LIMITS;
      for (const count of [agentMessagesPerDay, ownerMessagesPerDay, visitorMessagesPerDay])
        expect(body).toContain(
          `<dd>${messages.landing.plan.upTo.replace('{count}', String(count))}</dd>`,
        );
      const { spent, more, later } = messages.landing.plan;
      for (const { title } of [spent, more, later]) expect(body).toContain(title);
      // Whoever reads what they get is never told what the service may cost its operator.
      expect(JSON.stringify(messages.landing.plan)).not.toMatch(/USD|\$[1-9]/u);
      // Every public page leads there.
      expect(body).toContain(`href="${staticPath('landing', locale)}#plan"`);
      expect(body).toContain('id="plan"');
    }
  });

  it('says what the page is to search engines and link previews', () => {
    const read = (markup: string) => {
      const parsed = new DOMParser().parseFromString(`<head>${markup}</head>`, 'text/html');
      const attribute = (selector: string, name: string) =>
        parsed.querySelector(selector)?.getAttribute(name);
      return { title: parsed.title, attribute };
    };
    const front = read(renderPage('landing', 'ko').head);
    expect(front.title).toBe(ko.site.title);
    expect(front.attribute('meta[name=description]', 'content')).toBe(ko.site.description);
    expect(front.attribute('link[rel=canonical]', 'href')).toBe('https://frontdesk.robota.io/ko');
    expect(front.attribute('link[hreflang=en]', 'href')).toBe('https://frontdesk.robota.io/en');
    expect(front.attribute('link[hreflang=x-default]', 'href')).toBe(
      'https://frontdesk.robota.io/',
    );
    expect(front.attribute('meta[property="og:title"]', 'content')).toBe(ko.landing.title);
    expect(front.attribute('meta[property="og:image"]', 'content')).toBe(
      'https://frontdesk.robota.io/og-ko.png',
    );
    const terms = read(renderPage('terms', 'en').head);
    expect(terms.attribute('link[rel=canonical]', 'href')).toBe(
      'https://frontdesk.robota.io/terms?lang=en',
    );
    expect(terms.attribute('meta[property="og:image"]', 'content')).toBeUndefined();
  });

  it('puts a page into the shell and keeps what the server fills in', () => {
    const page = fillShell(shell, 'ko', renderPage('landing', 'ko'));
    expect(page).toContain('<html lang="ko">');
    expect(page.match(/<title>/gu)).toHaveLength(1);
    expect(page).toContain(ko.landing.title);
    expect(page).toContain('<!--desk-guide-->');
    expect(page).not.toContain('<noscript');
    expect(() => fillShell('<html>', 'en', { head: '', body: '' })).toThrow('exactly one');
  });

  it('lists every page in every language in the sitemap', () => {
    const parsed = new DOMParser().parseFromString(renderSitemap(), 'application/xml');
    expect(parsed.querySelector('parsererror')).toBeNull();
    expect([...parsed.querySelectorAll('loc')].map((node) => node.textContent)).toEqual(
      PAGES.map(({ page, locale }) => `https://frontdesk.robota.io${staticPath(page, locale)}`),
    );
  });

  it('offers the other language as a link', () => {
    const { body } = renderPage('terms', 'en');
    expect(body).toMatch(/href="\/terms\?lang=ko"[^>]*>/u);
    expect(body).toContain(ko.common.thisLanguage);
    expect(body).toContain(en.common.brand);
  });
});
