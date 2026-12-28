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
  const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const clips = new WeakMap();
  function clipOf(element, depth = 0) {
    if (!element) return viewport;
    if (depth >= 64) return;
    if (clips.has(element)) return clips.get(element);
    const outer = clipOf(element.parentElement, depth + 1);
    if (!outer) return;
    const box = { ...outer };
    const style = getComputedStyle(element);
    if (style.display !== 'inline' && style.display !== 'contents') {
      const rect = element.getBoundingClientRect();
      if (style.overflowX !== 'visible') {
        const left = rect.left + element.clientLeft;
        box.left = Math.max(box.left, left);
        box.right = Math.min(box.right, left + element.clientWidth);
      }
      if (style.overflowY !== 'visible') {
        const top = rect.top + element.clientTop;
        box.top = Math.max(box.top, top);
        box.bottom = Math.min(box.bottom, top + element.clientHeight);
      }
    }
    clips.set(element, box);
    return box;
  }

  const shown = (element) =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  function hit(element, rect, clip) {
    const left = Math.max(rect.left, clip.left),
      right = Math.min(rect.right, clip.right);
    const top = Math.max(rect.top, clip.top),
      bottom = Math.min(rect.bottom, clip.bottom);
    if (left >= right || top >= bottom) return;
    const x = (left + right) / 2,
      y = (top + bottom) / 2;
    if (document.elementFromPoint(x, y) === element) return { x, y };
  }

  // A decorative overlay can hide text while letting clicks pass through. Temporarily include
  // it in hit testing, then restore the page before checking actual link targets and capturing.
  const original = document.adoptedStyleSheets.slice();
  const overlays = new CSSStyleSheet();
  overlays.replaceSync('* { pointer-events: auto !important }');
  document.adoptedStyleSheets = [...original, overlays];
  const labels = new Map();
  function remember(element, part, point) {
    const a = element.closest('a[href]');
    if (!a || typeof a.href !== 'string' || a.href.length > 1024) return;
    const item = labels.get(a);
    if (item) item.name = (item.name + ' ' + part).slice(0, 180);
    else if (labels.size < 96) labels.set(a, { name: part.slice(0, 180), point });
  }

  // Read actual glyph fragments. A text node can span several lines or be partly behind another box.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let text = '',
    budget = 12_000;
  for (let n = 0; n < 50_000 && text.length < 8000 && budget > 0; n++) {
    const node = walker.nextNode();
    if (!node) break;
    const parent = node.parentElement;
    if (!node.length || !shown(parent)) continue;
    const clip = clipOf(parent);
    if (!clip || clip.top >= clip.bottom || clip.left >= clip.right) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.bottom <= clip.top || rect.top >= clip.bottom || rect.width === 0) continue;
    // Skip lines above the viewport even on a deep scroll into one long paragraph.
    let start = 0,
      end = node.length;
    if (rect.top < clip.top) {
      while (start < end) {
        const mid = (start + end) >>> 1;
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        if (range.getBoundingClientRect().bottom <= clip.top) start = mid + 1;
        else end = mid;
      }
    }
    let part = '',
      point;
    for (const glyph of node.substringData(start, budget)) {
      budget--;
      range.setStart(node, start);
      start += glyph.length;
      range.setEnd(node, start);
      const fragment = range.getBoundingClientRect();
      if (fragment.top >= clip.bottom) break;
      const target = hit(parent, fragment, clip);
      if (target && glyph.trim()) {
        part += glyph;
        point ??= target;
      } else part += ' ';
    }
    part = part.replace(/\s+/gu, ' ').trim();
    if (part) {
      text += (text ? '\n' : '') + part;
      remember(parent, part, point);
    }
  }
  let image = false;
  for (let i = 0; i < Math.min(document.images.length, 1000); i++) {
    const img = document.images[i];
    if (!img.naturalWidth || !shown(img)) continue;
    const clip = clipOf(img);
    const point = clip && hit(img, img.getBoundingClientRect(), clip);
    if (!point) continue;
    image = true;
    if (img.alt?.trim()) remember(img, img.alt.trim(), point);
  }
  document.adoptedStyleSheets = original;
  const links = [];
  for (const [a, { name, point }] of labels) {
    if (a.contains(document.elementFromPoint(point.x, point.y))) links.push({ name, url: a.href });
  }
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
