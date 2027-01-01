import { expect, it, vi } from 'vitest';

import { remoteAddress, viewerUrl } from '../../shared/remote-browser';
import { readingURL } from '../../shared/requested-site';
import { remoteBrowser } from '../remote-browser';

const sessionId = '11111111-1111-4111-8111-111111111111';
const targetId = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const address = new URL('https://shop.example.org/login');
const viewer =
  'https://live.browser.run/ui/view?wss=live.browser.run/api/devtools/browser/' +
  sessionId +
  '/page/' +
  targetId +
  '?jwt=eyJhIjoxfQ.eyJiIjoyfQ.signature';

import { capture } from '../../shared/__tests__/browser-capture';

function channel() {
  const target = new EventTarget();
  const tree = { url: address.href, loaderId: 'page1', id: 'p' };
  const called: string[] = [];
  const hook = {
    pixels: capture.jpeg,
    height: 1,
    afterCapture: () => {},
    onReady: () => {},
    pending: 0,
    selected: true,
    links: [{ x: 0.5, y: 0.5, href: address.origin + '/news' }] as unknown,
    navigate: () => {
      tree.loaderId = 'page2';
      tree.url = address.origin + '/news';
      return { frameId: tree.id, loaderId: tree.loaderId };
    },
  };
  const socket = Object.assign(target, {
    accept: vi.fn(),
    close: vi.fn(),
    send: vi.fn((raw: string) => {
      const { id, method, params } = JSON.parse(raw);
      called.push(method);
      if (method === 'Runtime.evaluate' && !params.returnByValue) hook.onReady();
      const result =
        method === 'Page.getFrameTree'
          ? { frameTree: { frame: tree } }
          : method === 'Page.getLayoutMetrics'
            ? {
                cssVisualViewport: {
                  clientWidth: 1,
                  clientHeight: hook.height,
                  pageX: 0,
                  pageY: 0,
                  scale: 1,
                },
              }
            : method === 'Page.captureScreenshot'
              ? { data: hook.pixels }
              : method === 'Page.createIsolatedWorld'
                ? { executionContextId: 42 }
                : method === 'Runtime.evaluate'
                  ? params.returnByValue
                    ? {
                        result: {
                          value: params.expression.includes('scrollBy') ? true : hook.links,
                        },
                      }
                    : hook.pending-- > 0
                      ? { result: { value: 'loading' } }
                      : { result: { objectId: 'original' } }
                  : method === 'Runtime.callFunctionOn'
                    ? { result: { value: hook.selected } }
                    : method === 'Page.navigate'
                      ? hook.navigate()
                      : {};
      if (method === 'Page.captureScreenshot') hook.afterCapture();
      queueMicrotask(() =>
        target.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })),
      );
    }),
  });
  return { socket, tree, called, hook };
}

function mock(url = viewer) {
  const c = channel();
  const browser = {
    connectSession: vi.fn(async () => ({
      webSocket: { fetch: async () => ({ webSocket: c.socket }) },
    })),
    acquire: vi.fn(async () => ({ sessionId })),
    devtools: { newTarget: vi.fn(async () => ({ id: targetId, type: 'page', url: address.href })) },
    getLiveView: vi.fn(async () => ({
      devtoolsFrontendUrl: url,
      webSocketDebuggerUrl: 'private',
      options: { mode: 'tab' },
    })),
    closeSession: vi.fn(async () => ({ status: 'closed' })),
    getSession: vi.fn(async (): Promise<unknown> => ({ sessionId })),
  };
  const remote = remoteBrowser(browser as unknown as BrowserRun);
  if (!remote) throw new Error('missing adapter');
  return { browser, remote, ...c };
}

it('asks for a fresh host-restricted browser, interactive tab and no recording', async () => {
  const { browser, remote } = mock();
  const id = await remote.acquire(address, 'origin');
  expect(browser.acquire).toHaveBeenCalledWith({
    guardrails: { allowedDomains: [address.hostname] },
    keepAlive: 30000,
    recording: false,
  });
  expect(await remote.view(id, address)).toBe(viewer);
  expect(browser.devtools.newTarget).toHaveBeenCalledWith(id, address.href);
  expect(browser.getLiveView).toHaveBeenCalledWith(id, {
    targetId,
    expiresInMs: 60000,
    mode: 'tab',
  });
  await remote.close(id);
  expect(browser.closeSession).toHaveBeenCalledWith(id);
  expect(remoteBrowser(undefined)).toBeUndefined();
});

it('omits hostname filters for web access without widening observable origins', async () => {
  const { browser, remote, tree, called } = mock();
  const page = new URL('https://search.naver.com/search.naver?query=tea');
  const id = await remote.acquire(page, 'web');
  expect(browser.acquire).toHaveBeenCalledExactlyOnceWith({
    keepAlive: 30000,
    recording: false,
  });
  tree.url = page.href;
  await remote.view(id, page);
  expect(await remote.snapshot(id)).toEqual(capture);
  tree.url = 'https://ssl.pstatic.net/';
  await expect(remote.snapshot(id)).rejects.toThrow('unavailable');
  await expect(remote.observe?.(id)).rejects.toThrow('unavailable');
  expect(called.filter((method) => method === 'Page.captureScreenshot')).toHaveLength(1);
  await remote.close(id);
});

it('applies the same project choice on unrelated sites without special cases', async () => {
  for (const page of [new URL('https://www.naver.com/'), address]) {
    const { browser, remote } = mock();
    await remote.acquire(page, 'web');
    expect(browser.acquire).toHaveBeenCalledExactlyOnceWith({ keepAlive: 30000, recording: false });
    await remote.acquire(page, 'origin');
    expect(browser.acquire).toHaveBeenLastCalledWith({
      guardrails: { allowedDomains: [page.hostname] },
      keepAlive: 30000,
      recording: false,
    });
  }
});

it('refuses mismatched or malformed viewer capabilities and hides upstream errors', async () => {
  for (const url of [
    viewer.replace(sessionId, 'other-session'),
    viewer.replace(targetId, 'another-target'),
    viewer.replace('live.browser.run', 'evil.example'),
    viewer.replace('wss=', 'wss=evil.example/'),
    viewer + '&wss=another',
    viewer.replace('jwt=', 'no='),
  ]) {
    await expect(mock(url).remote.view(sessionId, address)).rejects.toThrow('unavailable');
  }
  const { browser, remote } = mock();
  browser.getLiveView.mockRejectedValueOnce(new Error('private'));
  await expect(remote.view(sessionId, address)).rejects.toThrow(/^Remote browser unavailable$/);
});

it('needs a definite end or absence before reporting success', async () => {
  const { browser, remote } = mock();
  browser.closeSession.mockResolvedValue({ status: 'closing' });
  await expect(remote.close(sessionId)).rejects.toThrow('unavailable');
  browser.closeSession.mockRejectedValue(new Error('private'));
  browser.getSession.mockRejectedValueOnce(new Error('private'));
  await expect(remote.close(sessionId)).rejects.toThrow(/^Remote browser unavailable$/);
  browser.getSession.mockResolvedValue(null);
  await remote.close(sessionId);
});

it('accepts a reviewed sign-in page, never credentials, private addresses or lookalike frames', () => {
  for (const v of [address.href, 'https://shop.example.org/search?q=tea'])
    expect(remoteAddress(v)?.href).toBe(v);
  for (const v of [
    undefined,
    'https://10.0.0.2/',
    'https://a.b.internal/',
    'https://a.b.local/',
    'https://a.b:8000/',
    'https://user@shop.example.org/',
    'https://shop.example.org/login?token=123',
    'https://shop.example.org/checkout',
    'https://shop.example.org/auth/callback?code=x',
    'http://example.org/',
    'https://live.browser.run/',
  ])
    expect(remoteAddress(v)).toBeUndefined();
  expect(viewerUrl(viewer)).toBe(viewer);
  for (const v of [
    undefined,
    viewer.replace('https://', 'http://'),
    viewer.replace('run/ui', 'run.evil.org/ui'),
    viewer.replace('run/api', 'run.evil.org/api'),
    viewer + '#x',
  ])
    expect(viewerUrl(v)).toBeUndefined();
});

it('confines review to the same document and one guarded pointer pair', async () => {
  const { remote, called, tree } = mock();
  const id = await remote.acquire(address, 'origin');
  await remote.view(id, address);
  const point = { x: 0, y: 0 };
  const current = async () => true;
  const first = await remote.snapshot(id);
  expect(first).toEqual(capture);
  tree.loaderId = 'page2';
  expect(await remote.click(id, first, point, current, () => true)).toBe(false);
  const second = await remote.snapshot(id);
  expect(
    await remote.click(
      id,
      second,
      point,
      async () => false,
      () => true,
    ),
  ).toBe(false);
  expect(called).not.toContain('Input.dispatchMouseEvent');
  const revoked = await remote.snapshot(id);
  expect(
    await remote.click(
      id,
      revoked,
      point,
      vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
      () => true,
    ),
  ).toBe(false);
  expect(called).not.toContain('Input.dispatchMouseEvent');
  const last = await remote.snapshot(id);
  expect(await remote.click(id, last, point, current, () => true)).toBe(true);
  expect(await remote.click(id, last, point, current, () => true)).toBe(false);
  expect(called.filter((v) => v === 'Input.dispatchMouseEvent')).toHaveLength(2);
  tree.url = 'https://other.example.org/';
  await expect(remote.snapshot(id)).rejects.toThrow('unavailable');
  await remote.close(id);
  await expect(remote.snapshot(id)).rejects.toThrow('unavailable');
});

it('does not reinstall a stopped tab after a late launch', async () => {
  const { browser, remote } = mock();
  browser.getLiveView.mockImplementationOnce(async () => {
    await remote.close(sessionId);
    return {
      devtoolsFrontendUrl: viewer,
      webSocketDebuggerUrl: 'private',
      options: { mode: 'tab' },
    };
  });
  await expect(remote.view(sessionId, address)).rejects.toThrow('unavailable');
  await expect(remote.snapshot(sessionId)).rejects.toThrow('unavailable');
});

const click = { action: 'click', x: 0, y: 0 } as const;
const current = async () => true;
const active = () => true;

async function observe() {
  const app = mock();
  const id = await app.remote.acquire(address, 'origin');
  await app.remote.view(id, address);
  if (!app.remote.observe || !app.remote.advance) throw new Error('Missing automatic navigation');
  const view = await app.remote.observe(id);
  if ('manual' in view) throw new Error('Expected a readable demo page');
  const advance = app.remote.advance;
  return { ...app, id, view, advance };
}

it('follows a visible same-site anchor once without pressing a page control or disclosing its URL', async () => {
  const { called, socket, id, view, advance } = await observe();
  expect(view).toEqual({ capture, targets: [{ x: 0, y: 0, kind: 'link' }] });
  expect(await advance(id, view.capture, click, current, active)).toBe('moved');
  expect(await advance(id, view.capture, click, current, active)).toBe('stale');
  const nav = socket.send.mock.calls
    .map(([raw]) => JSON.parse(raw))
    .filter(({ method }) => method === 'Page.navigate');
  expect(nav).toHaveLength(1);
  expect(nav[0].params.url).toBe(address.origin + '/news');
  expect(called).not.toContain('Input.dispatchMouseEvent');
});

it.each(['navigation', 'pixels', 'afterCapture', 'lease'])(
  'refuses a change during the last verification (%s)',
  async (what) => {
    const { remote, tree, called, hook } = mock();
    const id = await remote.acquire(address, 'origin');
    await remote.view(id, address);
    const frame = await remote.snapshot(id);
    let checks = 0;
    const before = async () => {
      if (++checks === 2) {
        if (what === 'navigation') tree.loaderId = 'changed';
        if (what === 'pixels') hook.pixels = 'different';
      }
      return true;
    };
    if (what === 'afterCapture')
      hook.afterCapture = () => {
        tree.loaderId = 'changed';
      };
    expect(await remote.click(id, frame, { x: 0, y: 0 }, before, () => what !== 'lease')).toBe(
      false,
    );
    expect(called).not.toContain('Input.dispatchMouseEvent');
  },
);

it('hands visible credential fields to the person before capture and checks them again after capture', async () => {
  const { remote, hook, called } = mock();
  const id = await remote.acquire(address, 'origin');
  await remote.view(id, address);
  const initial = hook.links;
  hook.links = null;
  expect(await remote.observe?.(id)).toEqual({ manual: true });
  expect(called).not.toContain('Page.captureScreenshot');
  hook.links = initial;
  hook.afterCapture = () => {
    hook.links = null;
  };
  expect(await remote.observe?.(id)).toEqual({ manual: true });
  expect(called).toContain('Page.captureScreenshot');
  expect(called).not.toContain('Page.navigate');
});

it.each([
  'https://foreign.example.com/demo',
  'https://shop.example.org/logout',
  'https://shop.example.org/checkout',
  'https://shop.example.org/list?token=private',
  'https://shop.example.org/submit',
  'javascript:void(0)',
])('keeps a rejected link out of the model and refuses to move to %s', async (href) => {
  const { remote, hook, called } = mock();
  const id = await remote.acquire(address, 'origin');
  await remote.view(id, address);
  hook.links = [{ x: 0.5, y: 0.5, href }];
  const view = await remote.observe?.(id);
  expect(view).toEqual({ capture, targets: [] });
  if (!view || 'manual' in view) throw new Error('Expected a readable page');
  expect(await remote.advance?.(id, view.capture, click, current, active)).toBe('manual');
  expect(called).not.toContain('Page.navigate');
});

it.each(['url', 'pixels', 'loader', 'lease', 'password', 'target'])(
  'consumes and refuses a changed navigation proposal (%s)',
  async (what) => {
    const { advance, id, view, called, hook, tree } = await observe();
    if (what === 'url') hook.links = [{ x: 0.5, y: 0.5, href: address.origin + '/other' }];
    if (what === 'pixels') hook.pixels = 'changed';
    if (what === 'loader') tree.loaderId = 'other';
    if (what === 'password') hook.links = null;
    const keep = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(what !== 'lease');
    const move = what === 'target' ? { ...click, x: 1 } : click;
    expect(await advance(id, view.capture, move, keep, active)).toBe(
      what === 'password' || what === 'target' ? 'manual' : 'stale',
    );
    expect(await advance(id, view.capture, click, current, active)).toBe('stale');
    expect(called).not.toContain('Page.navigate');
    expect(called).not.toContain('Input.dispatchMouseEvent');
  },
);

it('requires the destination loader and does not replay an uncertain navigation', async () => {
  const { advance, id, view, called, hook } = await observe();
  hook.navigate = () => ({ frameId: 'p', loaderId: 'not-committed' });
  await expect(advance(id, view.capture, click, current, active)).rejects.toThrow(
    'Remote browser unavailable',
  );
  expect(await advance(id, view.capture, click, current, active)).toBe('stale');
  expect(called.filter((m) => m === 'Page.navigate')).toHaveLength(1);
});

it('keeps human approvals and auto navigation separate and scrolls only once', async () => {
  const { remote, id, view, advance, socket, called } = await observe();
  expect(await remote.click(id, view.capture, click, current, active)).toBe(false);
  const manual = await remote.snapshot(id);
  expect(await advance(id, manual, click, current, active)).toBe('stale');
  const fresh = await remote.observe?.(id);
  if (!fresh || 'manual' in fresh) throw new Error('Expected a readable page');
  const down = { action: 'down' } as const;
  expect(await advance(id, fresh.capture, down, current, active)).toBe('moved');
  expect(await advance(id, fresh.capture, down, current, active)).toBe('stale');
  expect(socket.send.mock.calls.filter(([raw]) => raw.includes('scrollBy'))).toHaveLength(1);
  expect(called).not.toContain('Input.dispatchMouseEvent');
  expect(called).not.toContain('Page.navigate');
});

it('distinguishes a viewer resize before dispatch from an uncertain navigation', async () => {
  const { advance, id, view, hook, called } = await observe();
  hook.height = 2;
  expect(await advance(id, view.capture, click, current, active)).toBe('changed');
  expect(called).not.toContain('Page.navigate');
  expect(await advance(id, view.capture, click, current, active)).toBe('stale');
});

async function readingTab(page = readingURL()) {
  const app = mock();
  app.tree.url = readingURL().href.replace('+', '%20');
  const id = await app.remote.acquire(page, 'web');
  await app.remote.view(id, page);
  const select = (date = '2000-02-29', valid = current, held = active) =>
    app.remote.fillReadingDate?.(id, date, valid, held);
  return { ...app, id, select };
}

it('offers one date selection on a fresh requested tab without interpolating the date into code', async () => {
  const { select, called, socket } = await readingTab();
  expect(await select()).toBe('filled');
  expect(await select()).toBe('manual');
  const actions = socket.send.mock.calls
    .map(([raw]) => JSON.parse(raw))
    .filter(({ method }) => method === 'Runtime.callFunctionOn');
  expect(actions).toHaveLength(1);
  const { params } = actions[0];
  expect(params.objectId).toBe('original');
  expect(params.functionDeclaration).not.toContain('2000-02-29');
  expect(params.arguments).toContainEqual({ value: '2000-02-29' });
  expect(called).not.toContain('Page.navigate');
  expect(called).not.toContain('Input.dispatchMouseEvent');
});

it.each(['other', 'date', 'extra', 'frame', 'loader', 'lease', 'signout', 'snapshot', 'close'])(
  'withholds the date for a changed or used tab (%s)',
  async (reason) => {
    const { remote, id, select, tree, hook, called } = await readingTab(
      reason === 'other' ? new URL('/elsewhere', readingURL()) : readingURL(),
    );
    let loaded = false;
    if (reason === 'snapshot') await remote.snapshot(id);
    if (reason === 'close') await remote.close(id);
    hook.onReady = () => {
      loaded = true;
      if (reason === 'extra') tree.url += '&other';
      if (reason === 'frame') tree.id = 'new';
      if (reason === 'loader') tree.loaderId = 'other';
    };
    expect(
      await select(
        reason === 'date' ? '2001-02-29' : undefined,
        async () => !loaded || reason !== 'signout',
        () => !loaded || reason !== 'lease',
      ),
    ).toBe(['lease', 'loader', 'frame', 'extra'].includes(reason) ? 'changed' : 'manual');
    expect(called).not.toContain('Runtime.callFunctionOn');
  },
);

it('never retries an unconfirmed selection or forwards browser diagnostics', async () => {
  const { select, called, hook } = await readingTab();
  hook.selected = false;
  expect(await select()).toBe('unconfirmed');
  expect(await select()).toBe('manual');
  expect(called.filter((method) => method === 'Runtime.callFunctionOn')).toHaveLength(1);
  const failed = await readingTab();
  failed.browser.connectSession.mockRejectedValueOnce(new Error('private'));
  expect(await failed.select()).toBe('unavailable');
  expect(await failed.select()).toBe('manual');
  expect(failed.browser.connectSession).toHaveBeenCalledOnce();
});

it.each(['initial', 'unexpected'])(
  'waits only for the initial blank document (%s)',
  async (reason) => {
    vi.useFakeTimers();
    try {
      const { select, tree, called } = await readingTab();
      const sequence = [
        'about:blank',
        reason === 'initial' ? readingURL().href : 'https://other.example.org/',
      ];
      Object.defineProperty(tree, 'url', { get: () => sequence.shift() ?? readingURL().href });
      const result = select();
      await vi.runAllTimersAsync();
      expect(await result).toBe(reason === 'initial' ? 'filled' : 'changed');
      expect(called.filter((m) => m === 'Runtime.callFunctionOn')).toHaveLength(
        reason === 'initial' ? 1 : 0,
      );
      expect(called).not.toContain('Page.navigate');
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(['empty', 'ready', 'navigated', 'ended'])(
  'never repeats a dispatch while observing a late picker (%s)',
  async (reason) => {
    const { hook, select, called, tree, socket } = await readingTab();
    hook.pending = reason === 'ready' ? 2 : 10;
    let active = true;
    hook.onReady = () => {
      if (reason === 'navigated') tree.loaderId = 'replaced';
      if (reason === 'ended') active = false;
    };
    expect(await select(undefined, current, () => active)).toBe(
      reason === 'empty' ? 'loading' : reason === 'ready' ? 'filled' : 'changed',
    );
    expect(called.filter((m) => m === 'Runtime.callFunctionOn')).toHaveLength(
      reason === 'ready' ? 1 : 0,
    );
    expect(called.filter((m) => m === 'Runtime.evaluate')).toHaveLength(
      reason === 'empty' ? 5 : reason === 'ready' ? 3 : 1,
    );
    expect(called.filter((m) => m === 'Page.bringToFront')).toHaveLength(1);
    for (const [raw] of socket.send.mock.calls)
      if (JSON.parse(raw).method !== 'Runtime.callFunctionOn')
        expect(raw).not.toContain('2000-02-29');
  },
);

it.each(['committed', 'timeout', 'cancelled', 'replaced', 'redirected', 'missing loader'])(
  'keeps a new target private until its first navigation commits (%s)',
  async (reason) => {
    vi.useFakeTimers();
    try {
      const { select, tree, called, socket } = await readingTab();
      const url = tree.url;
      tree.url = '';
      tree.loaderId = '';
      let held = true;
      const result = select(undefined, current, () => held);
      await vi.advanceTimersByTimeAsync(300);
      expect(called).toContain('Page.bringToFront');
      if (reason === 'cancelled') held = false;
      if (reason === 'replaced') tree.id = 'other';
      tree.url = reason === 'redirected' ? 'https://elsewhere.example/' : 'about:blank';
      await vi.advanceTimersByTimeAsync(1800);
      expect(called).not.toContain('Runtime.evaluate');
      expect(JSON.stringify(socket.send.mock.calls)).not.toContain('2000-02-29');
      if (reason !== 'timeout') tree.url = url;
      if (reason !== 'missing loader') tree.loaderId = 'committed';
      await vi.runAllTimersAsync();
      expect(await result).toBe(
        reason === 'committed' ? 'filled' : reason === 'timeout' ? 'loading' : 'changed',
      );
      expect(called.filter((m) => m === 'Runtime.callFunctionOn')).toHaveLength(
        reason === 'committed' ? 1 : 0,
      );
      expect(called).not.toContain('Page.navigate');
    } finally {
      vi.useRealTimers();
    }
  },
);
