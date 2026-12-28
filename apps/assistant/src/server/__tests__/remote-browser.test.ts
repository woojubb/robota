import { expect, it, vi } from 'vitest';

import { remoteAddress, viewerUrl } from '../../shared/remote-browser';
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
  const hook = { pixels: capture.jpeg, afterCapture: () => {} };
  const socket = Object.assign(target, {
    accept: vi.fn(),
    close: vi.fn(),
    send: vi.fn((raw: string) => {
      const { id, method } = JSON.parse(raw);
      called.push(method);
      const result =
        method === 'Page.getFrameTree'
          ? { frameTree: { frame: tree } }
          : method === 'Page.getLayoutMetrics'
            ? {
                cssVisualViewport: {
                  clientWidth: 1,
                  clientHeight: 1,
                  pageX: 0,
                  pageY: 0,
                  scale: 1,
                },
              }
            : method === 'Page.captureScreenshot'
              ? { data: hook.pixels }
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
  const id = await remote.acquire(address.hostname);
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
  const id = await remote.acquire(address.hostname);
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

it.each(['navigation', 'pixels', 'afterCapture', 'lease'])(
  'refuses a change during the last verification (%s)',
  async (what) => {
    const { remote, tree, called, hook } = mock();
    const id = await remote.acquire(address.hostname);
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
