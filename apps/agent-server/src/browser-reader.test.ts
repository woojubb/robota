import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { browserReader, resources } from './browser-reader.js';

vi.mock('node:crypto', async (importOriginal) => {
  let sequence = 0;
  return {
    ...await importOriginal<typeof import('node:crypto')>(),
    randomBytes: (size: number) => Buffer.alloc(size, ++sequence),
  };
});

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
  host: 'managed' | 'test' = 'managed',
) {
  const carrier = vi.fn(async (input: unknown, init: RequestInit) => {
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    expect(new Headers(init.headers).has('x-robota-browser-scope')).toBe(false);
    return site[String(input)]?.() ?? new Response(null, { status: 404 });
  });
  const render = vi.fn(async (input: unknown, init?: RequestInit) => {
    expect(String(input)).toBe('http://browser-render.internal/isolated' + (host === 'test' ? '/test/render' : '/render'));
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer executor');
    expect(init?.redirect).toBe('error');
    return answer();
  });
  const read = browserReader(
    'executor',
    { lookup: async () => [address], fetch: carrier as unknown as typeof fetch },
    render as unknown as typeof fetch,
    host,
  );
  return { read, carrier, render };
}

describe('the public browser reader', () => {
  it('distinguishes a missing browser view from a failed public fetch without leaking details', async () => {
    const options = { signal, offset: 0 };
    const site = { [url.href]: () => doc('Catalog') };
    for (const render of [
      () => new Response('internal detail', { status: 502 }),
      () => new Response('invalid JSON'),
      () => {
        throw new Error('internal detail');
      },
    ]) {
      expect(await setup(site, render).read(url, options)).toEqual({
        refused: 'render-unavailable',
      });
    }
    expect(await setup({}).read(url, options)).toEqual({ refused: 'unreachable' });
  });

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

describe('short-lived interactive views', () => {
  const handle = 'a'.repeat(64);
  const button = { x: 0, y: 0, kind: 'button' };
  const interaction = { handle, targets: [button] };
  const opts = { offset: 0, signal, interactive: true };
  const visible = { ...page, interaction };
  const location = url + 'visit';
  const site = { [url.href]: () => doc('Museum'), [location]: () => doc('Visit') };
  const wire = (call: [unknown, RequestInit?]) => JSON.parse(String(call[1]?.body));
  const scope = (call: [unknown, RequestInit?]) =>
    new Headers(call[1]?.headers).get('x-robota-browser-scope');

  it.each(['managed', 'test'] as const)('isolates concurrent %s tasks even for identical pages', async (host) => {
    const { read, render } = setup(site, () => Response.json(visible), undefined, host);
    const a = await read(url, opts);
    const b = await read(url, opts);
    if ('refused' in a || 'refused' in b || !a.interaction || !b.interaction)
      throw Error('Missing controls');
    const first = scope(render.mock.calls[0]!);
    const second = scope(render.mock.calls[1]!);
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    expect(second).toMatch(/^[0-9a-f]{64}$/u);
    expect(first).not.toEqual(second);
    expect(JSON.stringify(a)).not.toContain(first);
    expect(JSON.stringify(b)).not.toContain(second);
    await b.interaction.release();
    const next = await a.interaction.click(0, 0, signal);
    if ('refused' in next || !next.interaction) throw Error('Missing next frame');
    await next.interaction.release();
    expect(render.mock.calls.map(scope)).toEqual([first, second, second, first, first]);
    expect(render.mock.calls.map(wire).every((body) => !('scope' in body))).toBe(true);
  });

  it('pins opening, navigation, control release and failure to the selected test service', async () => {
    const replies = [
      {
        ...visible,
        links: [{ url: location, name: 'Visit' }],
        interaction: { handle, targets: [{ ...button, kind: 'link' }] },
      },
      { follow: location },
      { ...visible, url: location },
      {},
    ];
    const { read, render } = setup(
      site,
      () => replies.length ? Response.json(replies.shift()) : new Response(null, { status: 503 }),
      undefined,
      'test',
    );
    const start = await read(url, opts);
    if ('refused' in start || !start.interaction) throw Error('Missing controls');
    const next = await start.interaction.click(0, 0, signal);
    if ('refused' in next || !next.interaction) throw Error('Missing next page');
    await next.interaction.release();
    expect(await read(url, opts)).toEqual({ refused: 'render-unavailable' });
    expect(render.mock.calls.map(([input]) => input)).toEqual(
      Array(5).fill('http://browser-render.internal/isolated/test/render'),
    );
    const scopes = render.mock.calls.map(scope);
    expect(scopes.slice(0, 4)).toEqual(Array(4).fill(scopes[0]));
    expect(scopes[4]).not.toEqual(scopes[0]);
    expect(wire(render.mock.calls[3]!)).toEqual({ release: handle });
  });

  it('runs inline click handlers only for interactive documents under the source policy', async () => {
    const { read, render } = setup({
      [url.href]: () => doc('<button onclick="this.textContent=1">One</button>'),
    });
    await read(url, { offset: 0, signal });
    expect(wire(render.mock.calls[0]!).scripts).not.toBe(true);
    await read(url, opts);
    expect(wire(render.mock.calls[1]!)).toMatchObject({
      scripts: true,
      interactive: true,
      clickHashes: [createHash('sha256').update('this.textContent=1').digest('base64')],
    });
  });

  it('keeps a single-use click out of the returned data and never fetches the page again for a button', async () => {
    const after = {
      ...page,
      text: 'Welcome back',
      interaction: { ...interaction, handle: 'b'.repeat(64) },
    };
    const replies = [visible, after, {}];
    const { read, carrier, render } = setup(site, () => Response.json(replies.shift()));
    const start = await read(url, opts);
    expect(wire(render.mock.calls[0]!)).toMatchObject({ interactive: true });
    if ('refused' in start || !start.interaction) throw Error('Missing controls');
    expect(JSON.stringify(start)).not.toContain(handle);
    const [next, replay] = await Promise.all([
      start.interaction.click(0, 0, signal),
      start.interaction.click(0, 0, signal),
    ]);
    expect(next).toMatchObject({ text: after.text });
    expect(replay).toEqual({ refused: 'not-allowed' });
    expect(wire(render.mock.calls[1]!)).toEqual({ click: { handle, x: 0, y: 0 } });
    expect(carrier.mock.calls.filter(([u]) => String(u) === url.href)).toHaveLength(1);
    if ('refused' in next || !next.interaction) throw Error('No new controls');
    await start.interaction.release();
    await next.interaction.release();
    await next.interaction.release();
    expect(wire(render.mock.calls[2]!)).toEqual({ release: 'b'.repeat(64) });
    expect(render).toHaveBeenCalledTimes(3);
    expect(await next.interaction.click(0, 0, signal)).toEqual({ refused: 'not-allowed' });
  });

  it('only fetches the public link seen on the last page, with all redirects checked', async () => {
    for (const follow of [
      location,
      url + 'unseen',
      url + 'login',
      url + 'private',
      'https://other.example/',
      url + 'redirect',
    ]) {
      const links = [
        location,
        url + 'login',
        url + 'private',
        'https://other.example/',
        url + 'redirect',
      ].map((url) => ({ url, name: 'Exhibit' }));
      const replies = [
        { ...visible, links, interaction: { handle, targets: [{ ...button, kind: 'link' }] } },
        { follow },
        { ...page, url: location },
      ];
      const { read, carrier } = setup(
        { ...site, [url + 'redirect']: () => moved(url + 'login') },
        () => Response.json(replies.shift()),
      );
      const start = await read(url, { ...opts, withhold: ['private'] });
      if ('refused' in start || !start.interaction) throw Error('Missing link');
      const next = await start.interaction.click(0, 0, signal);
      if (follow === location) expect(next).toMatchObject({ url: location });
      else expect(next).toEqual({ refused: 'not-allowed' });
      expect(carrier.mock.calls.map(([u]) => String(u))).not.toContainEqual(
        expect.stringMatching(/other|unseen|login|private/),
      );
    }
  });

  it('does not follow a destination returned for a button or offer controls to a legacy caller', async () => {
    const replies = [
      visible,
      { ...visible, links: [{ url: location, name: 'Visit' }] },
      { follow: location },
    ];
    const { read, carrier } = setup(site, () => Response.json(replies.shift()));
    expect(await read(url, { offset: 0, signal })).toEqual(page);
    const start = await read(url, opts);
    if ('refused' in start || !start.interaction) throw Error('Missing controls');
    expect(await start.interaction.click(0, 0, signal)).toEqual({ refused: 'not-allowed' });
    expect(carrier.mock.calls.map(([u]) => String(u))).not.toContain(location);
  });

  it('drops invalid targets, unexpected fields and invalid handles', async () => {
    for (const broken of [
      { ...interaction, handle: 'bad' },
      ...[
        [],
        [button, button],
        [{ ...button, x: 1 }],
        [{ ...button, y: -1 }],
        [{ ...button, kind: 'submit' }],
        [{ ...button, token: 'no' }],
      ].map((targets) => ({ handle, targets })),
    ]) {
      const { read } = setup(site, () => Response.json({ ...page, interaction: broken }));
      expect(await read(url, opts)).toEqual(page);
    }
  });
});
