import { describe, expect, it, vi } from 'vitest';

import { createAgentRunCapability } from '../agent-run.js';
import { browserAddress, validBrowserCapture } from '../contract/index.js';
import type { IBrowserPage, TBrowserReader } from '../index.js';
import { createWebTools } from '../web-tools.js';
import { capture } from './__fixtures__/browser-capture.js';

const url = 'https://news.example.org/article';
const next = 'https://news.example.org/details';
const signal = new AbortController().signal;
const page = (address: URL): IBrowserPage => ({
  url: address.href,
  title: 'Article',
  text: 'A rendering.',
  links: [{ name: 'Details', url: next }],
  capture,
});

function setup(reader: TBrowserReader = async (address) => page(address)) {
  const browser = vi.fn(reader);
  const spending = vi.fn(async (): Promise<void> => undefined);
  const web = createWebTools(
    { search: vi.fn(), readPage: vi.fn(), browser },
    {
      bounds: { searches: 0, pages: 4, browser: true },
      said: () => [next, url],
      currentInput: 'Visit ' + url,
      withhold: ['Confidential'],
      spending,
    },
  );
  return { web, browser, spending };
}

describe('a browser selected for a single operator run', () => {
  it('reserves the browser tool names only on explicit selection', () => {
    const normalize = createAgentRunCapability({
      models: ['a'],
      defaultModel: 'a',
      web: 'operator-projects',
    }).normalize;
    const context = { projectId: 'p_test', connections: [] };
    const request = { input: 'Open', web: { browser: true } };
    expect(normalize(request, context)).toMatchObject({ web: { browser: true, pages: 2 } });
    expect(() => normalize(request, { ...context, ownerId: 'member' })).toThrow(/this project/);
    for (const name of ['browser_open', 'browser_follow', 'browser_scroll', 'browser_search']) {
      const tools = [{ name, description: 'Custom', parameters: { type: 'object' } }];
      expect(() => normalize({ ...request, tools }, context)).toThrow(/tools:/);
      expect(() => normalize({ ...request, tools, web: {} }, context)).not.toThrow();
    }
  });

  it('opens only current input, follows a mark and scrolls the current page', async () => {
    const { web, browser } = setup();
    expect(await web.call('browser_open', { url: next }, signal)).toMatchObject({ isError: true });
    const opened = await web.call('browser_open', { url }, signal);
    expect(opened).toMatchObject({ capture, sources: [{ title: 'Article', url }] });
    expect(opened.text).toContain('"mark":1');
    expect(opened.text).not.toContain(capture.jpeg);
    await web.call('browser_follow', { mark: 1 }, signal);
    await web.call('browser_scroll', { direction: 'down' }, signal);
    await web.call('browser_scroll', { direction: 'up' }, signal);
    expect(browser.mock.calls.map(([address, options]) => [address.href, options.offset])).toEqual([
      [url, 0],
      [next, 0],
      [next, 1],
      [next, 0],
    ]);
  });
});

describe('read-only browser boundaries', () => {
  it('offers no browser without the flag, a host reader and page capacity', () => {
    const options = {
      said: () => [],
      withhold: [],
      spending: async () => undefined,
    };
    const access = { search: vi.fn(), readPage: vi.fn(), browser: vi.fn() };
    for (const [host, bounds] of [
      [access, { searches: 0, pages: 1 }],
      [access, { searches: 0, pages: 1, browser: false }],
      [access, { searches: 1, pages: 0, browser: true }],
      [
        { ...access, browser: undefined },
        { searches: 1, pages: 1, browser: true },
      ],
    ] as const) {
      expect(
        createWebTools(host, { ...options, bounds }).tools.some((tool) =>
          tool.name.startsWith('browser_'),
        ),
      ).toBe(false);
    }
  });

  it('never sends extra arguments, linked text, unlisted marks or addresses from another origin', async () => {
    const links = [
      'https://elsewhere.example.org/',
      'http://news.example.org/article',
      'https://user:pass@news.example.org/',
      url + '#section',
      url + '?access_token=private',
      url + '?name=confid%65ntial',
      url + '/delete',
      next,
    ].map((address) => ({ url: address, name: address === next ? 'Details' : 'Unsafe' }));
    const { browser, web } = setup(async (address) => ({ ...page(address), links }));
    const view = await web.call('browser_open', { url }, signal);
    expect(view.text).not.toContain('Unsafe');
    expect(view.text).toContain('"mark":1,"name":"Details"');
    for (const [name, args] of [
      ['browser_open', { url, method: 'POST' }],
      ['browser_follow', { mark: 1, url: next }],
      ['browser_follow', { mark: 2 }],
      ['browser_follow', { mark: 1.5 }],
      ['browser_follow', { mark: '1' }],
      ['browser_scroll', { direction: 'down', url }],
      ['browser_scroll', { direction: 'up' }],
      ['browser_scroll', { direction: 'later' }],
    ] as const) {
      expect((await web.call(name, args, signal)).isError).toBe(true);
    }
    expect(browser).toHaveBeenCalledOnce();
    expect(browser).toHaveBeenCalledWith(new URL(url), {
      offset: 0,
      signal,
      withhold: ['Confidential'],
    });
  });

  it('does not replace a valid position after a denied redirect or expose renderer failures', async () => {
    const { browser, web, spending } = setup();
    await web.call('browser_open', { url }, signal);
    browser.mockResolvedValueOnce(page(new URL('https://elsewhere.example.org/')));
    browser.mockRejectedValueOnce(new Error('hidden'));
    browser.mockResolvedValueOnce({ refused: 'not-allowed' });
    for (let i = 0; i < 3; i++) {
      const result = await web.call('browser_follow', { mark: 1 }, signal);
      expect(result).toMatchObject({ isError: true });
      expect(result).not.toHaveProperty('capture');
      expect(result.text).not.toContain('hidden');
    }
    expect(browser.mock.calls.map(([address]) => address.href)).toEqual([url, next, next, next]);
    expect((await web.call('read_page', { url }, signal)).text).toContain('No pages');
    expect(spending.mock.calls).toEqual(
      Array.from({ length: 4 }, () => [{ webPages: 1, webBrowserPages: 1 }]),
    );
  });

  it('stops before dispatch if spending cancels the run and after dispatch if the reader returns late', async () => {
    const before = new AbortController();
    const after = new AbortController();
    const { web, spending, browser } = setup(async (address) => {
      after.abort();
      return page(address);
    });
    spending.mockImplementationOnce(async () => before.abort());
    const attempt = (controller: AbortController) =>
      web.call('browser_open', { url }, controller.signal);
    await expect(attempt(before)).rejects.toMatchObject({ code: 'cancelled' });
    expect(browser).not.toHaveBeenCalled();
    await expect(attempt(after)).rejects.toMatchObject({ code: 'cancelled' });
    expect(web.use.position).toBeUndefined();
  });

  it('rejects unsafe targets and private data before opening a browser view', () => {
    for (const address of [
      'http://news.example.org',
      'https://news.example.org:8443/',
      'https://127.0.0.1/',
      'https://name.local/',
      'https://user:pass@news.example.org/',
      url + '?n=person%40example.org',
      url + '?n=Confid%65ntial',
      url + '?n=%2540',
      url + '?n=%00',
      url + '/d3183773-0d18-4d6a-9c7d-70f2eb55b0da',
      url + '?access_token=value',
      url + '?X-Amz-Signature=value',
      url + '/sign-out',
      url + '/%64elete',
      url + '/reset/secret',
      url + '#private',
    ])
      expect(browserAddress(address, ['Confidential']), address).toBeUndefined();
    expect(browserAddress(url + '?page=2')?.href).toBe(url + '?page=2');
  });

  it('validates bounded JPEGs and the dimensions of their encoded frames', async () => {
    expect(validBrowserCapture(capture)).toBe(true);
    for (const bad of [
      { ...capture, jpeg: capture.jpeg.slice(0, -4) },
      { ...capture, jpeg: capture.jpeg.repeat(60) },
      { ...capture, jpeg: 'data:image/jpeg;base64,' + capture.jpeg },
      { ...capture, width: 2 },
      { ...capture, height: 1201 },
      { ...capture, extra: 'no' },
    ])
      expect(validBrowserCapture(bad)).toBe(false);
    const { web } = setup(async (address) => ({
      ...page(address),
      capture: { ...capture, width: 2 },
    }));
    expect(await web.call('browser_open', { url }, signal)).toMatchObject({ isError: true });
    expect(web.use.position).toBeUndefined();
  });
});
