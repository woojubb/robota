import { request } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { guiHeadHtml, resolveGuiRoot } from '../../base/server/page.js';
import { publicWsUrl } from '../../base/server/local-mode.js';
import { findChromium } from '../../testing/browser-driver.js';
import { finishedMessage, signIn } from '../../testing/gui-page.js';
import { startHarness } from '../../testing/harness.js';
import { startReverseProxy } from '../../testing/reverse-proxy.js';

import type { IHarness } from '../../testing/harness.js';
import type { IReverseProxy } from '../../testing/reverse-proxy.js';

const chromium = findChromium();

let harness: IHarness | undefined;
let proxy: IReverseProxy | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  await proxy?.close();
  proxy = undefined;
});

/**
 * The reverse proxy a published agent sits behind, as the bundle's configuration routes it: `/ws/`
 * to the WebSocket port with the prefix stripped, everything else to the GUI port, the Host kept.
 */
const publish = (): Promise<IReverseProxy> =>
  startReverseProxy((path) => {
    const local = harness?.local;
    if (local?.gui === undefined) return undefined;
    return path.startsWith('/ws/')
      ? { port: Number(new URL(local.wsUrl).port), path: path.slice('/ws'.length) }
      : { port: Number(new URL(local.gui.url).port), path };
  });

describe('the page address of a published agent', () => {
  it('marks only pages served in hosted mode and preserves the connection markup', () => {
    const wsUrl = 'wss://agent.example.com/ws/?token=t&example=e';
    expect(guiHeadHtml(wsUrl, false)).toBe(
      '<meta name="ws-url" content="wss://agent.example.com/ws/?token=t&amp;example=e" />',
    );
    expect(guiHeadHtml(wsUrl, true)).toContain(
      '<meta name="personal-agent-hosted" content="true" />',
    );
  });

  it('reaches the WebSocket through the proxy, secure when the site is', () => {
    expect(publicWsUrl('https://agent.example.com', 'a b')).toBe(
      'wss://agent.example.com/ws/?token=a%20b',
    );
    expect(publicWsUrl('http://agent.test:8080', 't')).toBe('ws://agent.test:8080/ws/?token=t');
  });
});

describe.skipIf(chromium === undefined || resolveGuiRoot() === undefined)(
  'a published agent in a real browser, through a reverse proxy',
  () => {
    it('admits the public host with its access code and chats over the proxied WebSocket', async () => {
      // The agent needs its public address to start, so the proxy listens first.
      proxy = await publish();
      const publicOrigin = `http://agent.test:${proxy.port}`;
      const accessCode = 'c'.repeat(43);
      harness = await startHarness({
        gui: true,
        server: { publicOrigin, guiPort: 0, wsPort: 0, accessCode },
      });
      harness.model.script({ text: 'Hello from the published agent.' });
      expect(new URL(harness.local.gui!.url).hostname).toBe('127.0.0.1');

      const browser = await chromium!.launch([
        // The test host name is resolved to this machine and reached directly, never via a proxy.
        '--host-resolver-rules=MAP agent.test 127.0.0.1',
        '--no-proxy-server',
      ]);
      try {
        const page = await browser.newPage();
        await signIn(page, `${publicOrigin}/`, accessCode);
        expect(page.url().startsWith(`${publicOrigin}/`)).toBe(true);
        const wsMeta = await page.getAttribute('meta[name="ws-url"]', 'content');
        expect(wsMeta).toMatch(new RegExp(`^ws://agent\\.test:${proxy.port}/ws/\\?token=`, 'u'));
        expect(await page.getAttribute('meta[name="personal-agent-hosted"]', 'content')).toBe(
          'true',
        );

        await page.locator('main textarea').first().fill('Hi');
        await page.keyboard.press('Enter');
        await finishedMessage(page, 'Hello from the published agent.').waitFor();

        // Another host name pointed at the same proxy is refused.
        const { port } = proxy;
        const other = await new Promise<number>((resolve, reject) => {
          request({ host: '127.0.0.1', port, path: '/', headers: { host: 'evil.test' } }, (res) =>
            resolve(res.statusCode ?? 0),
          )
            .on('error', reject)
            .end();
        });
        expect(other).toBe(403);
      } finally {
        await browser.close();
      }
    });
  },
);
