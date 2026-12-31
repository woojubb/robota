import { describe, expect, it, vi } from 'vitest';

import { browserSearchForm, BROWSER_SEARCH, DAILY_FORTUNE } from '../contract/index.js';
import type { IBrowserPage, IWebUse } from '../index.js';
import { createWebTools } from '../web-tools.js';
import { capture } from './__fixtures__/browser-capture.js';

const url = 'https://www.example.org/';
const form = { action: url + 'en/search', field: 'query' };
const ask = 'Search "green tea" on ' + url;
const signal = new AbortController().signal;

function site(input = ask, searches = 1, pages = 2, use?: IWebUse) {
  const browser = vi.fn(async (at: URL): Promise<IBrowserPage> => ({
    url: at.href,
    title: 'Shop',
    text: 'Tea',
    links: [],
    capture,
    search: form,
  }));
  const spending = vi.fn(async (): Promise<void> => undefined);
  const search = vi.fn(async () => ({ results: [{ title: 'Shop', url, text: 'Tea' }] }));
  const readPage = vi.fn(async (at: URL) => ({
    url: at.href,
    title: 'Shop',
    text: 'Tea',
    cut: false,
  }));
  const web = createWebTools(
    { search, browser, readPage },
    {
      bounds: { browser: true, pages, searches },
      fortuneZone: 'Asia/Seoul',
      currentInput: input,
      said: () => [ask, input],
      withhold: ['Confidential'],
      spending,
      use,
    },
  );
  const open = () => web.call('browser_open', { url }, signal);
  const submit = () => web.call('browser_search', {}, signal);
  return { browser, spending, search, readPage, web, open, submit };
}

describe('a public site search', () => {
  it('keeps the requested site as the source of a relationship reading', async () => {
    const { web, open, submit, spending } = site('Search "love fortune" on ' + url);
    expect(web.tools.some(({ name }) => name === DAILY_FORTUNE)).toBe(false);
    expect((await web.call(DAILY_FORTUNE, {}, signal)).isError).toBe(true);
    expect(spending).not.toHaveBeenCalled();
    await open();
    expect(await submit()).toMatchObject({
      isError: false,
      sources: [{ url: form.action + '?query=love+fortune' }],
    });
  });

  it('does not fall back to the offline reading when a site search is unavailable', async () => {
    const web = createWebTools(undefined, {
      bounds: { pages: 0, searches: 0 },
      fortuneZone: 'Asia/Seoul',
      currentInput: 'Search "love fortune" on ' + url,
      said: () => [],
      withhold: [],
      spending: vi.fn(),
    });
    expect(web.tools).toEqual([]);
    expect((await web.call(DAILY_FORTUNE, {}, signal)).isError).toBe(true);
  });

  it.each([
    ask,
    'Please search for “green tea” on ' + url.toUpperCase(),
    url + ' search “green tea”',
    url + '\uc5d0\uc11c "green tea"\ub97c \uac80\uc0c9\ud574 \uc918',
    url + ' \uac80\uc0c9\uc5b4 "green tea"',
  ])('uses only the named site and term in %s', async (input) => {
    const { browser, spending, search, web, open, submit } = site(input);
    expect(web.tools.some(({ name }) => name === BROWSER_SEARCH)).toBe(false);
    const opened = await open();
    expect(opened.text).toContain('"searchAvailable":true');
    expect(opened.text).not.toContain(form.action);
    expect(opened.text).not.toContain(form.field);
    expect(web.tools.find(({ name }) => name === BROWSER_SEARCH)?.parameters).toMatchObject({
      properties: {},
      additionalProperties: false,
    });
    const expected = form.action + '?query=green+tea';
    const result = await submit();
    expect(result).toMatchObject({ isError: false, capture, sources: [{ url: expected }] });
    expect(result.text).not.toContain(form.action);
    expect(web.tools.some(({ name }) => name === BROWSER_SEARCH)).toBe(false);
    expect(browser.mock.calls.map(([target]) => target.href)).toEqual([url, expected]);
    expect(search).not.toHaveBeenCalled();
    expect(spending.mock.calls).toEqual([
      [{ webPages: 1, webBrowserPages: 1 }],
      [
        {
          webSearches: 1,
          webLookupSearches: 1,
          webSiteSearches: 1,
          webPages: 1,
          webBrowserPages: 1,
        },
      ],
    ]);
    expect(web.use).toMatchObject({ pages: 2, searches: 1 });
  });

  it('keeps the action and field out of a subsequent scroll', async () => {
    const { open, submit, web } = site(ask, 1, 3);
    await open();
    await submit();
    const next = await web.call('browser_scroll', { direction: 'down' }, signal);
    expect(next.isError).toBe(false);
    expect(next.text).not.toContain(form.action);
    expect(next.text).not.toContain(form.field);
  });

  it('revalidates a held form and ignores any replacement query from the model', async () => {
    const { web, open } = site();
    await open();
    const resume = site(ask, 1, 2, structuredClone(web.use));
    const refused = await resume.web.call('browser_search', { query: 'another' }, signal);
    expect(refused.isError).toBe(true);
    expect(resume.spending).not.toHaveBeenCalled();
    expect((await resume.submit()).isError).toBe(false);
    const wrong = structuredClone(web.use);
    if (!wrong.position) throw new Error('expected a browser position');
    wrong.position.search = { ...form, action: 'https://elsewhere.example.org/search' };
    const changed = site(ask, 1, 2, wrong);
    expect((await changed.submit()).isError).toBe(true);
    expect(changed.browser).not.toHaveBeenCalled();
  });

  it('never derives a form target from a previous turn, page, or ordinary search', async () => {
    const ordinary = site('Search "tea"', 2);
    expect((await ordinary.web.call('web_search', { query: 'Tea' }, signal)).isError).toBe(false);
    // The result is already public in the saved state. It still cannot authorize a different site.
    const other = site('Search "tea" on https://other.example.org/', 2, 2, ordinary.web.use);
    for (const { open, submit, browser } of [ordinary, other]) {
      expect((await open()).isError).toBe(false);
      expect((await submit()).isError).toBe(true);
      expect(browser).toHaveBeenCalledOnce();
    }
  });

  it('denies ambiguous, private and credential-like values before spending', async () => {
    for (const text of [
      'search tea',
      '"tea"',
      'do not search "tea"',
      'search "tea" and "fruit"',
      'search "Confidential"',
      'search "a@b.com"',
      'search "010 1234 5678"',
      'search "sk-abcdefghijklmnopqrstuvxyz"',
      'search "123456"',
      'search "1234"',
      'search "credential ABC"',
      'search "my phone number"',
      'search "password mySecret"',
      'search "tea&q=secret"',
      'search "tea" on https://second.example.org/',
    ]) {
      const { open, submit, browser, spending } = site(url + ' ' + text);
      expect((await open()).text).not.toContain('searchAvailable');
      expect((await submit()).isError).toBe(true);
      expect(browser).toHaveBeenCalledOnce();
      expect(spending).toHaveBeenCalledOnce();
    }
  });

  it('never forwards a site-specific request or a rejected credential through ordinary search', async () => {
    for (const query of [
      'password dummy value',
      'my password is demo',
      'OTP 5811',
      '\ube44\ubc00\ubc88\ud638 test',
      '\uc778\uc99d \ubc88\ud638 1234',
      '\uc778\uc99d\ucf54\ub4dc 4321',
      'api key dummy',
    ]) {
      const { web, search, spending } = site('Regular conversation');
      expect((await web.call('web_search', { query }, signal)).isError).toBe(true);
      expect(search).not.toHaveBeenCalled();
      expect(spending).not.toHaveBeenCalled();

      const local = site('Search "' + query + '" on ' + url);
      expect((await local.open()).text).not.toContain('searchAvailable');
      expect((await local.submit()).isError).toBe(true);
      expect(local.web.tools.some(({ name }) => name === 'web_search')).toBe(false);
      for (const value of [query, query.split(' ').at(-1)]) {
        expect((await local.web.call('web_search', { query: value }, signal)).isError).toBe(true);
      }
      expect(local.search).not.toHaveBeenCalled();
      expect(local.spending).toHaveBeenCalledOnce();
    }
    const local = site();
    expect(local.web.tools.some(({ name }) => name === 'web_search')).toBe(false);
    expect((await local.web.call('web_search', { query: 'green tea' }, signal)).isError).toBe(true);
    expect(local.search).not.toHaveBeenCalled();
    expect(local.spending).not.toHaveBeenCalled();
  });

  it('charges before dispatch, including failure, and enforces both existing budgets', async () => {
    for (const [searches, pages] of [
      [1, 1],
      [0, 2],
    ] as const) {
      const { browser, open, submit } = site(ask, searches, pages);
      await open();
      expect((await submit()).isError).toBe(true);
      expect(browser).toHaveBeenCalledOnce();
    }
    const { web, open, submit, browser, spending } = site(ask, 1, 3);
    await open();
    browser.mockImplementationOnce(async () => {
      expect(spending).toHaveBeenLastCalledWith({
        webPages: 1,
        webBrowserPages: 1,
        webSearches: 1,
        webLookupSearches: 1,
        webSiteSearches: 1,
      });
      throw new Error('provider');
    });
    expect((await submit()).isError).toBe(true);
    expect((await submit()).isError).toBe(true);
    expect((await web.call('web_search', { query: 'tea' }, signal)).isError).toBe(true);
    expect(browser).toHaveBeenCalledTimes(2);
  });

  it('never offers a form on a different landing page or trusts a cross-origin view', async () => {
    const { open, submit, web, browser } = site();
    const rendered = { title: 'Shop', text: 'Tea', links: [], capture, search: form };
    browser.mockResolvedValueOnce({ ...rendered, url: url + 'second' });
    expect((await open()).text).not.toContain('searchAvailable');
    expect((await submit()).isError).toBe(true);
    expect(browser).toHaveBeenCalledOnce();
    const next = site();
    await next.open();
    next.browser.mockResolvedValueOnce({ ...rendered, url: 'https://other.example.org/' });
    expect(await next.submit()).toEqual(expect.objectContaining({ isError: true }));
    expect(web.use.pages).toBe(1);
    expect(next.web.use).toMatchObject({ pages: 2, searches: 1 });
  });

  it('does not accept other actions, fields or origins, even from a host', () => {
    const page = new URL(url);
    for (const [path, field] of [
      ['search', 'q'],
      ['en/search/', 'search'],
      ['en-us/search.html', 's'],
      ['search.php', 'keyword'],
      ['en/search', 'query'],
    ]) {
      const allowed = { action: url + path, field };
      expect(browserSearchForm(allowed, page)).toEqual(allowed);
    }
    for (const value of [
      null,
      { ...form, field: 'destination' },
      { ...form, hidden: true },
      ...[
        'http://www.example.org/search',
        'https://other.example.org/search',
        url + 'find',
        url + 'delete/search',
        url + 'search?x=y',
        url + 'search#go',
        url + 'search?',
        url + 'search#',
        url + '%2fsearch',
        url + 'check-out/search',
      ].map((action) => ({ ...form, action })),
    ])
      expect(browserSearchForm(value, page)).toBeUndefined();
  });

  it('uses the browser boundary for ordinary lookups in the same run', async () => {
    for (const path of [
      'auth/login',
      'signin',
      'login',
      'checkout',
      'purchase',
      'form',
      'credentials',
      '#login',
      '?token=secret',
    ]) {
      const address = url + path;
      const { web, search, readPage } = site(address);
      expect((await web.call('read_page', { url: address }, signal)).isError).toBe(true);
      expect((await web.call('web_search', { query: 'open ' + address }, signal)).isError).toBe(
        true,
      );
      expect(search).not.toHaveBeenCalled();
      expect(readPage).not.toHaveBeenCalled();
    }
    const { web, readPage, search } = site(url, 2);
    await web.call('read_page', { url }, signal);
    expect(readPage).toHaveBeenCalledWith(
      new URL(url),
      expect.objectContaining({
        browserWithhold: ['Confidential'],
      }),
    );
    await web.call('web_search', { query: 'site:example.org tea?' }, signal);
    await web.call('web_search', { query: 'AC/DC' }, signal);
    expect(search).toHaveBeenCalledTimes(2);
  });
});
