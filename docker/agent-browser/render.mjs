import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium } from 'playwright-core';

const VIEW = { width: 640, height: 480 };
const TYPES = new Set([
  'text/css',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);
// The network boundary is the container's disabled egress. The only responses this browser can
// consume are the supplied document and its same-origin stylesheets and raster images.
const POLICY = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  'sandbox allow-same-origin',
].join('; ');

// The caller resolves and pins public addresses before fetching. This process never resolves a name.
function address(value) {
  if (typeof value !== 'string' || value.length > 1024 || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/u.test(url.hostname)) return;
  if (/(^|\.)(localhost|local|internal|home\.arpa)$/u.test(url.hostname)) return;
  return url;
}

export function documentOf(input) {
  const { url, html, offset, assets } = input ?? {};
  const target = address(url);
  if (!target || typeof html !== 'string' || !html.trim()) return;
  if (!Number.isInteger(offset) || offset < 0 || offset > 15) return;
  if (!Array.isArray(assets) || assets.length > 8) return;
  const resources = new Map();
  for (const item of assets) {
    const asset = address(item?.url);
    if (typeof item?.contentType !== 'string') return;
    const type = item.contentType.split(';', 1)[0].trim().toLowerCase();
    if (!asset || asset.origin !== target.origin || !TYPES.has(type)) return;
    asset.hash = '';
    if (resources.has(asset.href) || typeof item.base64 !== 'string') return;
    const body = Buffer.from(item.base64, 'base64');
    if (!body.length || body.toString('base64') !== item.base64) return;
    resources.set(asset.href, { contentType: type, body });
  }
  return { url: target.href, html, offset, resources };
}

async function supply(context, page, { url, html, resources }) {
  const main = new URL(url);
  main.hash = '';
  let opened = false;
  let bytesLeft = 12 * 1024 * 1024;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', async (route) => {
    const request = route.request();
    const deny = () => route.abort('blockedbyclient');
    if (request.method() !== 'GET' || request.frame() !== page.mainFrame()) return deny();
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (request.isNavigationRequest()) {
      if (opened || request.url() !== main.href) return deny();
      opened = true;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: { ...headers, 'content-security-policy': POLICY, 'x-dns-prefetch-control': 'off' },
        body: html,
      });
    }
    const asset = resources.get(request.url());
    if (
      !asset ||
      request.resourceType() !== (asset.contentType === 'text/css' ? 'stylesheet' : 'image')
    )
      return deny();
    bytesLeft -= asset.body.length;
    if (bytesLeft < 0) return deny();
    return route.fulfill({ ...asset, headers });
  });
}

// Evaluated by the driver in the same viewport as the screenshot, with page scripts disabled.
function visiblePage() {
  const visible = (r) =>
    r.width &&
    r.height &&
    r.bottom > 0 &&
    r.right > 0 &&
    r.top < innerHeight &&
    r.left < innerWidth;
  const shown = (element) =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let text = '';
  for (let n = 0; n < 50_000 && text.length < 8000; n++) {
    const node = walker.nextNode();
    if (!node) break;
    if (!node.length || !shown(node.parentElement)) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!visible(rect)) continue;
    // A single paragraph can span several screens. Pick just the visible lines.
    const startAt = (y) => {
      let lo = 0,
        hi = node.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        if (range.getBoundingClientRect().bottom <= y) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const start = rect.top < 0 ? startAt(0) : 0;
    const end = rect.bottom > innerHeight ? startAt(innerHeight) : node.length;
    const part = node
      .substringData(start, Math.max(0, Math.min(end - start, 8000)))
      .replace(/\s+/gu, ' ')
      .trim();
    if (part) text += (text ? '\n' : '') + part;
  }
  const links = [];
  for (const a of document.links) {
    if (!shown(a) || !visible(a.getBoundingClientRect())) continue;
    const name = (
      a.innerText ||
      a.getAttribute('aria-label') ||
      a.querySelector('img')?.alt ||
      ''
    ).trim();
    if (name && typeof a.href === 'string' && a.href.length <= 1024)
      links.push({ name: name.slice(0, 180), url: a.href });
    if (links.length === 96) break;
  }
  const image = Array.from(document.images).some(
    (img) => img.naturalWidth && visible(img.getBoundingClientRect()) && shown(img),
  );
  return {
    title: document.title.trim().slice(0, 256),
    text: text.slice(0, 8000),
    links,
    image,
    y: scrollY,
  };
}

// Keep the original layout. Chromium can downsample a viewport without navigating or reflowing.
async function capture(page, y) {
  const session = await page.context().newCDPSession(page);
  for (const [scale, quality] of [
    [1, 72],
    [0.75, 54],
    [0.5, 45],
    [0.375, 37],
    [0.25, 30],
    [0.125, 22],
  ]) {
    const { data } = await session.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality,
      clip: { ...VIEW, x: 0, y, scale },
      captureBeyondViewport: false,
    });
    if (data.length && data.length <= 16_384)
      return { jpeg: data, width: VIEW.width * scale, height: VIEW.height * scale };
  }
  throw new Error('Capture exceeds budget');
}

export async function render(input, signal) {
  signal.throwIfAborted();
  const home = await mkdtemp(join(tmpdir(), 'render-'));
  let browser;
  const stop = () => {
    void browser?.close().catch(() => undefined);
  };
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      headless: true,
      timeout: 6000,
      env: {
        HOME: home,
        TMPDIR: home,
        XDG_CACHE_HOME: home,
        XDG_CONFIG_HOME: home,
        PATH: '/usr/bin:/bin',
      },
      args: [
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-background-networking',
        '--no-pings',
      ],
    });
    signal.addEventListener('abort', stop, { once: true });
    signal.throwIfAborted();
    const context = await browser.newContext({
      viewport: VIEW,
      offline: true,
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
      reducedMotion: 'reduce',
      locale: 'ko-KR',
    });
    const page = await context.newPage();
    await supply(context, page, input);
    await page.goto(input.url, { timeout: 5000 });
    const scrolled = await page.evaluate((top) => {
      if (
        !document.body ||
        top >= (document.scrollingElement ?? document.documentElement).scrollHeight
      )
        return false;
      window.scrollTo({ top, behavior: 'instant' });
      return true;
    }, input.offset * VIEW.height);
    if (!scrolled || page.url() !== input.url) return;
    const { title, text, links, image, y } = await page.evaluate(visiblePage);
    if (!text && !image) return;
    const allowed = links.filter((link) => address(link.url)).slice(0, 24);
    const screenshot = await capture(page, y);
    signal.throwIfAborted();
    return { url: input.url, title, text, links: allowed, capture: screenshot };
  } finally {
    signal.removeEventListener('abort', stop);
    try {
      await browser?.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}
