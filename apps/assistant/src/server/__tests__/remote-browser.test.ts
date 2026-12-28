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

function mock(url = viewer) {
  const browser = {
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
  return { browser, remote };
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
