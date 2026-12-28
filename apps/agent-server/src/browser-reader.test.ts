import { describe, expect, it, vi } from 'vitest';

import { browserReader, resources } from './browser-reader.js';

const url = new URL('https://museum.example/');
const doc = (body: string, type = 'text/html') =>
  new Response(body, { headers: { 'content-type': type } });
const moved = (location: string) => new Response(null, { status: 302, headers: { location } });
const signal = new AbortController().signal;
const page = {
  url: url.href,
  text: 'Welcome',
  title: 'Museum',
  links: [],
  capture: {
    width: 1,
    height: 1,
    jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z',
  },
};

function setup(
  site: Record<string, () => Response>,
  answer: () => Response = () => Response.json(page),
  address = '93.184.216.34',
) {
  const carrier = vi.fn(async (input: unknown, init: RequestInit) => {
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    return site[String(input)]?.() ?? new Response(null, { status: 404 });
  });
  const render = vi.fn(async (input: unknown, init?: RequestInit) => {
    expect(String(input)).toBe('http://browser-render.internal/render');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer executor');
    expect(init?.redirect).toBe('error');
    return answer();
  });
  const read = browserReader(
    'executor',
    { lookup: async () => [address], fetch: carrier as unknown as typeof fetch },
    render as unknown as typeof fetch,
  );
  return { read, carrier, render };
}

describe('the public browser reader', () => {
  it('limits attempted candidates and evaluates repeated forbidden assets just once', () => {
    const allow = vi.fn(() => false);
    const repeated = '<img src="/asset">'.repeat(1000);
    const unique = Array.from({ length: 1000 }, (_, i) => `<img src="/image-${i}">`).join('');
    expect(resources(repeated, url, allow).assets).toEqual([]);
    expect(allow).toHaveBeenCalledOnce();
    allow.mockClear();
    expect(resources(unique, url, allow).assets).toEqual([]);
    expect(allow).toHaveBeenCalledTimes(32);
  });

  it('provides only checked public documents and bounded same-site resources to the private renderer', async () => {
    const html =
      '<link rel="stylesheet" href="/site.css"><img src="/small"><img src="/large"><img src="https://other.example/image"><img src="/redirect"><img src="/pixel?token=private"><img src="/blocked.png"><script src="https://other.example/third.js"></script>';
    const { read, carrier, render } = setup({
      [url.href]: () => doc(html),
      [url + 'robots.txt']: () => doc('User-agent: *\nDisallow: /blocked.png\n', 'text/plain'),
      [url + 'site.css']: () => doc('p{}', 'text/css'),
      [url + 'small']: () => doc('x', 'image/png'),
      [url + 'large']: () => doc('x'.repeat(384001), 'image/png'),
      [url + 'redirect']: () => moved('https://other.example/'),
    });
    expect(await read(url, { signal, offset: 1 })).toEqual(page);
    expect(render).toHaveBeenCalledOnce();
    const body = JSON.parse(String(render.mock.calls[0]?.[1]?.body));
    expect(body).toEqual({
      url: url.href,
      html,
      offset: 1,
      scripts: true,
      assets: [
        { url: url + 'site.css', contentType: 'text/css', base64: 'cHt9' },
        { url: url + 'small', contentType: 'image/png', base64: 'eA==' },
      ],
    });
    expect(carrier.mock.calls.map(([at]) => String(at))).not.toContainEqual(
      expect.stringMatching(/other\.example|pixel|third|blocked/),
    );
  });

  it('supplies only checked scripts with their original policy and narrows the renderer search data', async () => {
    const policy = "script-src 'self'";
    const html = [
      '<script src="/main.js"></script><script type="module" src="/bundle.mjs?v=2"></script>',
      '<script src="/wrong.js"></script><script src="/route.js"></script>',
      '<script src="/private.js"></script><script src="/big.js"></script>',
      '<script src="/login"></script><script src="/action.js?token=bad"></script>',
      '<script type="application/ld+json" src="/data.js"></script>',
      '<script src="https://elsewhere.example/a.js"></script>',
      '<img src="/image.js">',
    ].join('');
    const search = { action: url + 'search', field: 'q' };
    const { read, render, carrier } = setup(
      {
        [url.href]: () =>
          new Response(html, {
            headers: { 'content-type': 'text/html', 'content-security-policy': policy },
          }),
        [url + 'robots.txt']: () => doc('User-agent: *\nDisallow: /private.js\n', 'text/plain'),
        [url + 'main.js']: () => doc('a', 'application/javascript; charset=utf-8'),
        [url + 'bundle.mjs?v=2']: () => doc('b', 'text/javascript'),
        [url + 'wrong.js']: () => doc('c', 'text/css'),
        [url + 'route.js']: () => moved('https://other.example/code.js'),
        [url + 'image.js']: () => doc('d', 'application/javascript'),
        [url + 'big.js']: () => doc('x'.repeat(384001), 'text/javascript'),
      },
      () => Response.json({ ...page, search }),
    );
    expect(await read(url, { signal, offset: 0 })).toEqual({ ...page, search });
    const body = JSON.parse(String(render.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ scripts: true, policy });
    expect(body.assets).toEqual([]);
    expect(body.scriptAssets).toEqual([
      { url: url + 'main.js', contentType: 'application/javascript', base64: 'YQ==' },
      { url: url + 'bundle.mjs?v=2', contentType: 'text/javascript', base64: 'Yg==' },
    ]);
    expect(carrier.mock.calls.map(([at]) => String(at))).not.toContainEqual(
      expect.stringMatching(/other|private|elsewhere|login|action|data\.js/),
    );
  });

  it('enables inline scripts without accepting an arbitrary form destination', async () => {
    const { read, render } = setup(
      { [url.href]: () => doc('<script>document.title="Title"</script>') },
      () =>
        Response.json({ ...page, search: { action: 'https://other.example/search', field: 'q' } }),
    );
    expect(await read(url, { offset: 0, signal })).toEqual(page);
    expect(JSON.parse(String(render.mock.calls[0]?.[1]?.body))).toMatchObject({ scripts: true });
  });

  it('keeps a page static if its policy cannot safely be forwarded', async () => {
    const { read, render } = setup({
      [url.href]: () =>
        new Response('<script src="/main.js"></script>', {
          headers: { 'content-type': 'text/html', 'content-security-policy': 'a'.repeat(8193) },
        }),
    });
    await read(url, { signal, offset: 0 });
    const body = JSON.parse(String(render.mock.calls[0]?.[1]?.body));
    expect(body.scripts).not.toBe(true);
    expect(body.assets).toEqual([]);
  });

  it('refuses private resolutions, instructions outside robots policy, and cross-origin redirects before rendering', async () => {
    for (const { read, render } of [
      setup({ [url.href]: () => doc('private') }, undefined, '127.0.0.1'),
      setup({
        [url + 'robots.txt']: () => doc('User-agent: *\nDisallow: /\n', 'text/plain'),
        [url.href]: () => doc('forbidden'),
      }),
      setup({ [url.href]: () => moved('https://other.example/') }),
      setup({
        [url + 'robots.txt']: () => moved('https://other.example/'),
        [url.href]: () => doc('unavailable policy'),
      }),
      setup({ [url.href]: () => doc('something', 'application/json') }),
    ]) {
      expect(await read(url, { signal, offset: 0 })).toHaveProperty('refused');
      expect(render).not.toHaveBeenCalled();
    }
  });

  it('never invents a capture for a missing, misdirected or broken renderer response', async () => {
    for (const answer of [
      () => new Response(null, { status: 503 }),
      () => Response.json({ ...page, url: 'https://other.example/' }),
      () => Response.json({ ...page, capture: {} }),
      () => new Response('x'.repeat(160001)),
    ]) {
      const { read, render } = setup({ [url.href]: () => doc('Welcome') }, answer);
      expect(await read(url, { signal, offset: 0 })).toHaveProperty('refused');
      expect(render).toHaveBeenCalledOnce();
    }
  });
});
