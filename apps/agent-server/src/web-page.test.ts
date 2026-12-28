import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { rulesFor } from './robots.js';
import { browserHtml, webPageReader } from './web-page.js';

vi.mock('./robots.js', async (original) => {
  const actual = await original<typeof import('./robots.js')>();
  return { ...actual, rulesFor: vi.fn(actual.rulesFor) };
});

const korean = JSON.parse(
  readFileSync(new URL('./__fixtures__/pages.json', import.meta.url), 'utf8'),
) as Record<string, string>;

const ARTICLE =
  '<html><head><title>Opening hours</title></head><body><script>track()</script>' +
  '<h1>Opening hours</h1><p>The museum is open from ten to six.</p></body></html>';

const html = (body: string | Uint8Array<ArrayBuffer>, type = 'text/html; charset=utf-8') =>
  new Response(body, { headers: { 'content-type': type } });
const bytes = (name: string) => new Uint8Array(Buffer.from(korean[name] ?? '', 'base64'));
const moved = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });

type TSite = Record<
  string,
  (init: RequestInit & { headers: Record<string, string> }) => Response | Promise<Response>
>;

/** A reader on a stand-in network: each address answers as its site says, and every name resolves as told. */
function reader(site: TSite, addresses: Record<string, string[]> = {}) {
  const sent: { url: string; init: RequestInit }[] = [];
  const carrier = vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    sent.push({ url, init });
    const answer = site[url];
    if (answer) return answer(init as never);
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    throw new Error(`Nothing answers at ${url}`);
  });
  const lookup = vi.fn(async (name: string) => addresses[name] ?? ['93.184.216.34']);
  const read = webPageReader({ fetch: carrier as unknown as typeof fetch, lookup });
  return {
    sent,
    lookup,
    pages: () => sent.map(({ url }) => url).filter((url) => !url.endsWith('/robots.txt')),
    rules: () => sent.map(({ url }) => url).filter((url) => url.endsWith('/robots.txt')),
    read: (
      url: string,
      options: {
        maxChars?: number;
        signal?: AbortSignal;
        browserWithhold?: readonly string[];
      } = {},
    ) =>
      read(new URL(url), {
        ...options,
        maxChars: options.maxChars ?? 8_000,
        signal: options.signal ?? new AbortController().signal,
      }),
  };
}

describe('reading a page', () => {
  it('keeps ordinary page reads in a browser turn from following private redirects', async () => {
    const from = 'https://museum.example/start';
    for (const path of ['checkout', 'login', 'page?token=hidden', 'protected-name']) {
      const { read, pages } = reader({ [from]: () => moved('/' + path) });
      expect(await read(from, { browserWithhold: ['protected-name'] })).toEqual({
        refused: 'not-allowed',
      });
      expect(pages()).toEqual([from]);
    }
  });

  it('gives its title and its readable text', async () => {
    const { read } = reader({ 'https://museum.example/hours': () => html(ARTICLE) });
    expect(await read('https://museum.example/hours')).toEqual({
      url: 'https://museum.example/hours',
      title: 'Opening hours',
      text: 'Opening hours\nThe museum is open from ten to six.',
      cut: false,
    });
  });

  it('takes plain text and Markdown as they are, and says when it was cut', async () => {
    const { read } = reader({
      'https://a.example/notes.md': () => html('# Notes\n\nOne line.', 'text/markdown'),
      'https://a.example/long.txt': () => html('word '.repeat(5_000), 'text/plain'),
    });
    expect(await read('https://a.example/notes.md')).toMatchObject({ title: 'Notes', cut: false });
    const long = await read('https://a.example/long.txt', { maxChars: 100 });
    expect(long).toMatchObject({ cut: true });
    expect('text' in long && long.text.length).toBeLessThanOrEqual(100);
  });

  it('asks as itself, once, for text only, and sends nothing of anybody', async () => {
    const { read, sent } = reader({ 'https://museum.example/hours': () => html(ARTICLE) });
    await read('https://museum.example/hours');
    for (const { init } of sent) {
      expect(init.method ?? 'GET').toBe('GET');
      expect(init.redirect).toBe('manual');
      const headers = new Headers(init.headers);
      expect(headers.get('user-agent')).toMatch(/^RobotaPageReader\/\d.* \(\+https:\/\//);
      expect([...headers.keys()].sort()).toEqual(['accept', 'user-agent']);
    }
    expect(sent.map(({ url }) => url)).toEqual([
      'https://museum.example/robots.txt',
      'https://museum.example/hours',
    ]);
  });

  it.each(['eucKrInMarkup', 'eucKrInShortMarkup'])(
    'reads an old Korean page that names its charset only in its markup (%s)',
    async (name) => {
      const { read } = reader({ 'https://old.example/': () => html(bytes(name), 'text/html') });
      const page = await read('https://old.example/');
      expect(page).toMatchObject({ title: korean.title });
      expect('text' in page && page.text).toContain(korean.sentence);
    },
  );

  it('goes by the charset of the answer first, by a name it knows', async () => {
    const { read } = reader({
      'https://a.example/': () => html(bytes('eucKrWithoutWord'), 'text/html;charset="EUC-KR"'),
      'https://b.example/': () => html(bytes('eucKrInMarkup'), 'text/html; charset=x-unheard-of'),
      'https://c.example/': () => html(bytes('utf8'), 'text/html'),
    });
    for (const url of ['https://a.example/', 'https://b.example/', 'https://c.example/'])
      expect(await read(url)).toMatchObject({ title: korean.title });
  });
});

describe('where a page may be', () => {
  it('asks over https whatever the address says, also after a redirect', async () => {
    const { read, sent } = reader({
      'https://museum.example/hours': () => moved('http://www.museum.example/hours'),
      'https://www.museum.example/hours': () => html(ARTICLE),
    });
    expect(await read('http://museum.example/hours')).toMatchObject({
      url: 'https://www.museum.example/hours',
    });
    expect(sent.every(({ url }) => url.startsWith('https://'))).toBe(true);
  });

  const REFUSED = [
    'https://platform-data.internal/v1',
    'https://router.local/',
    'https://app.localhost/',
    'https://nas.home.arpa/',
    'https://intranet/',
    'https://localhost/',
    'https://metadata.google.internal/',
    'https://93.184.216.34/',
    'https://[2606:2800:220:1::1]/',
    'https://museum.example:8443/',
    'https://ada:secret@museum.example/',
    'https://platform-data.internal./v1',
    'ftp://museum.example/',
  ];

  it.each(REFUSED)('refuses %s and sends nothing there', async (url) => {
    const { read, sent } = reader({});
    expect(await read(url)).toEqual({ refused: 'not-allowed' });
    expect(sent).toEqual([]);
  });

  it.each(REFUSED)('refuses a redirect to %s and sends nothing there', async (url) => {
    const { read, pages } = reader({ 'https://museum.example/': () => moved(url) });
    expect(await read('https://museum.example/')).toEqual({ refused: 'not-allowed' });
    expect(pages()).toEqual(['https://museum.example/']);
  });

  it('refuses a public name that leads to a private address, first or after a redirect', async () => {
    const inside = {
      'inside.example': ['10.0.0.8'],
      'both.example': ['93.184.216.34', '127.0.0.1'],
    };
    const { read, pages } = reader(
      { 'https://museum.example/': () => moved('https://inside.example/') },
      inside,
    );
    for (const url of [
      'https://inside.example/',
      'https://both.example/',
      'https://museum.example/',
    ])
      expect(await read(url)).toEqual({ refused: 'not-allowed' });
    expect(pages()).toEqual(['https://museum.example/']);
  });

  it.each([1, 2, 3])(
    'judges the address redirect %i leads to as it does the first, by its name and by where it leads',
    async (last) => {
      for (const target of ['https://platform-data.internal/', 'https://inside.example/']) {
        const way = Array.from({ length: last }, (_, hop) => `https://hop-${hop}.example/`);
        const site = Object.fromEntries(
          way.map((url, hop) => [url, () => moved(way[hop + 1] ?? target)]),
        );
        const { read, sent, pages } = reader(site, {
          'inside.example': ['10.0.0.8'],
          'platform-data.internal': ['93.184.216.34'],
        });
        expect(await read('https://hop-0.example/')).toEqual({ refused: 'not-allowed' });
        expect(pages()).toEqual(way);
        // Its robots.txt is not asked for either.
        expect(sent.filter(({ url }) => url.startsWith(target))).toEqual([]);
      }
    },
  );

  it('opens no address longer than 2,048 characters, first or after a redirect', async () => {
    const start = 'https://museum.example/';
    const long = (length: number) => start + 'x'.repeat(length - start.length);
    const { read, sent, pages } = reader({
      [long(2_048)]: () => html(ARTICLE),
      'https://moved.example/': () => moved(long(2_049)),
    });
    expect(await read(long(2_049))).toEqual({ refused: 'not-allowed' });
    expect(sent).toEqual([]);
    expect(await read('https://moved.example/')).toEqual({ refused: 'not-allowed' });
    expect(pages()).toEqual(['https://moved.example/']);
    expect(await read(long(2_048))).toMatchObject({ title: 'Opening hours' });
  });

  it('gives up on a name that leads nowhere and on redirects without end', async () => {
    const { read, pages } = reader(
      {
        'https://loop.example/': () => moved('/'),
        'https://lost.example/': () => new Response(null, { status: 302 }),
      },
      { 'nowhere.example': [] },
    );
    for (const url of [
      'https://nowhere.example/',
      'https://loop.example/',
      'https://lost.example/',
    ])
      expect(await read(url)).toEqual({ refused: 'unreachable' });
    expect(pages()).toHaveLength(5);
  });
});

describe('what a page may cost', () => {
  it('refuses what is not text, is too large, is empty or is not there', async () => {
    let released = false;
    const { read } = reader({
      'https://a.example/pdf': () => html('%PDF-1.7', 'application/pdf'),
      'https://a.example/untyped': () => new Response(new Uint8Array([1])),
      'https://a.example/declared': () =>
        new Response('x', {
          headers: { 'content-type': 'text/html', 'content-length': '3000001' },
        }),
      'https://a.example/endless': () =>
        new Response(
          new ReadableStream({
            pull: (controller) => controller.enqueue(new Uint8Array(1_000_000)),
            cancel: () => void (released = true),
          }),
          { headers: { 'content-type': 'text/html' } },
        ),
      'https://a.example/blank': () => html('<html><body><script>render()</script></body></html>'),
      'https://a.example/gone': () => new Response('Not here', { status: 404 }),
      'https://a.example/broken': () => Promise.reject(new TypeError('fetch failed')),
    });
    const refused = async (path: string) => read(`https://a.example/${path}`);
    expect(await refused('pdf')).toEqual({ refused: 'not-text' });
    expect(await refused('untyped')).toEqual({ refused: 'not-text' });
    expect(await refused('declared')).toEqual({ refused: 'too-large' });
    expect(await refused('endless')).toEqual({ refused: 'too-large' });
    expect(released).toBe(true);
    expect(await refused('blank')).toEqual({ refused: 'empty' });
    expect(await refused('gone')).toEqual({ refused: 'unreachable' });
    expect(await refused('broken')).toEqual({ refused: 'unreachable' });
  });

  const silent = ({ signal }: RequestInit) =>
    new Promise<Response>((_, reject) =>
      signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true }),
    );

  it('waits ten seconds for a page and not for ever', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const given = new AbortController();
      setTimeout(() => given.abort(new DOMException('Too slow', 'TimeoutError')), ms / 100);
      return given.signal;
    });
    try {
      const { read } = reader({ 'https://slow.example/': silent });
      expect(await read('https://slow.example/')).toEqual({ refused: 'unreachable' });
      expect(timeout.mock.calls.flat()).toContain(10_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it('stops with its caller', async () => {
    const stopping = new AbortController();
    const { read } = reader({
      'https://slow.example/': (init) => {
        setTimeout(() => stopping.abort());
        return silent(init);
      },
    });
    await expect(read('https://slow.example/', { signal: stopping.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe("a site's own rules", () => {
  const rules = (text: string) => () =>
    new Response(text, { headers: { 'content-type': 'text/plain' } });

  it('keep the reader from a page, also from one it is led to', async () => {
    const { read, pages } = reader({
      'https://shut.example/robots.txt': rules('User-agent: RobotaPageReader\nDisallow: /private'),
      'https://shut.example/open': () => html(ARTICLE),
      'https://museum.example/': () => moved('https://shut.example/private/a'),
    });
    expect(await read('https://shut.example/private/a')).toEqual({ refused: 'not-allowed' });
    expect(await read('https://museum.example/')).toEqual({ refused: 'not-allowed' });
    expect(pages()).toEqual(['https://museum.example/']);
    expect(await read('https://shut.example/open')).toMatchObject({ title: 'Opening hours' });
  });

  it('are read once for all the pages of a run, and taken apart once', async () => {
    vi.mocked(rulesFor).mockClear();
    const { read, rules: asked } = reader({
      'https://museum.example/robots.txt': rules('User-agent: *\nDisallow: /private'),
      'https://museum.example/a': () => moved('/b'),
      'https://museum.example/b': () => html(ARTICLE),
    });
    const { signal } = new AbortController();
    await Promise.all(['a', 'b'].map((path) => read(`https://museum.example/${path}`, { signal })));
    expect(await read('https://museum.example/private', { signal })).toEqual({
      refused: 'not-allowed',
    });
    expect(asked()).toHaveLength(1);
    expect(rulesFor).toHaveBeenCalledTimes(1);
    await read('https://museum.example/b');
    expect(asked()).toHaveLength(2);
  });

  it('hold as far as they were read when there is more of them than is read', async () => {
    const start = 'User-agent: *\nDisallow: /private\n';
    // The last line that fits is cut in the middle, where it would close the whole site.
    const cut = `${start}#${'x'.repeat(512_000 - start.length - '#\nDisallow: /'.length)}\nDisallow: /nothing\n`;
    for (const headers of [new Headers(), new Headers({ 'content-length': `${cut.length}` })]) {
      const { read } = reader({
        'https://museum.example/robots.txt': () => new Response(cut, { headers }),
        'https://museum.example/': () => html(ARTICLE),
      });
      expect(await read('https://museum.example/private')).toEqual({ refused: 'not-allowed' });
      expect(await read('https://museum.example/')).toMatchObject({ title: 'Opening hours' });
    }
  });

  it.each([
    ['are missing', () => new Response('', { status: 404 })],
    ['fail', () => new Response('User-agent: *\nDisallow: /', { status: 500 })],
    ['break off', () => Promise.reject(new TypeError('fetch failed'))],
    ['lie where nothing may be asked', () => moved('https://platform-data.internal/')],
  ])('count as permission when they %s', async (_what, answer) => {
    const { read, sent } = reader({
      'https://museum.example/robots.txt': answer,
      'https://museum.example/': () => html(ARTICLE),
    });
    expect(await read('https://museum.example/')).toMatchObject({ title: 'Opening hours' });
    expect(sent.map(({ url }) => url)).not.toContain('https://platform-data.internal/');
  });
});

describe('isolated browser HTML input', () => {
  it('accepts the full bounded HTML document for rendering', async () => {
    const document = ARTICLE.padEnd(4_000_000);
    const body = await browserHtml(html(document));
    expect(body.length).toBe(document.length);
    expect(body.startsWith(ARTICLE)).toBe(true);
  });

  it('refuses both declared and streamed overflow before rendering', async () => {
    const declared = html(ARTICLE);
    declared.headers.set('content-length', '4000001');
    await expect(browserHtml(declared)).rejects.toMatchObject({ refusal: 'too-large' });
    expect(declared.bodyUsed).toBe(false);
    await expect(browserHtml(html(ARTICLE.padEnd(4_000_001)))).rejects.toMatchObject({
      refusal: 'too-large',
    });
  });
});
