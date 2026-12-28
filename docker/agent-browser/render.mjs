import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium } from 'playwright-core';

import { visibleControls } from './controls.mjs';

const VIEW = { width: 640, height: 480 };
const TYPES = new Set([
  'text/css',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);
const SCRIPT_TYPES = new Set(['text/javascript', 'application/javascript']);

// The network boundary is the container's disabled egress. The only responses this browser can
// consume are the supplied document and a closed set of same-origin resources.
const policy = (scripts, clickHashes) =>
  [
    "default-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "connect-src 'none'",
    // Match only the inline click code the caller observed. A site's own CSP still
    // applies independently and can deny these handlers.
    clickHashes.length
      ? "script-src-attr 'unsafe-hashes' " +
        clickHashes.map((hash) => "'sha256-" + hash + "'").join(' ')
      : "script-src-attr 'none'",
    scripts ? "script-src 'self' 'unsafe-inline'" : "script-src 'none'",
    scripts ? 'sandbox allow-same-origin allow-scripts' : 'sandbox allow-same-origin',
  ].join('; ');

// Combine policies as independent requirements. The renderer never contacts reporting endpoints.
function originalPolicy(policy) {
  return policy
    .split(',')
    .map((part) =>
      part
        .split(';')
        .filter((directive) => !/^report-(?:uri|to)(?:\s|$)/iu.test(directive.trim()))
        .join(';'),
    )
    .join(',');
}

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
  const { url, html, offset, assets, scripts = false, policy: source = '' } = input ?? {};
  if (typeof scripts !== 'boolean') return;
  if (typeof source !== 'string' || source.length > 8192 || /[^\x20-\x7e]/u.test(source)) return;
  const target = address(url);
  if (!target || typeof html !== 'string' || !html.trim()) return;
  if (!Number.isInteger(offset) || offset < 0 || offset > 15) return;
  const { scriptAssets = [], interactive = false, clickHashes = [] } = input;
  if (typeof interactive !== 'boolean') return;
  if (
    !Array.isArray(clickHashes) ||
    clickHashes.length > 32 ||
    (clickHashes.length && (!scripts || !interactive)) ||
    clickHashes.some((hash) => typeof hash !== 'string' || !/^[A-Za-z0-9+/]{43}=$/u.test(hash))
  )
    return;
  if (
    !Array.isArray(assets) ||
    !Array.isArray(scriptAssets) ||
    assets.length + scriptAssets.length > 8
  )
    return;
  if (!scripts && scriptAssets.length) return;
  const resources = new Map();
  for (const [index, item] of [...assets, ...scriptAssets].entries()) {
    const asset = address(item?.url);
    if (typeof item?.contentType !== 'string') return;
    const type = item.contentType.split(';', 1)[0].trim().toLowerCase();
    if (!asset || asset.origin !== target.origin) return;
    if (!(index < assets.length ? TYPES : SCRIPT_TYPES).has(type)) return;
    asset.hash = '';
    if (resources.has(asset.href) || typeof item.base64 !== 'string') return;
    const body = Buffer.from(item.base64, 'base64');
    if (!body.length || body.toString('base64') !== item.base64) return;
    resources.set(asset.href, { contentType: type, body });
  }
  const csp = [policy(scripts, clickHashes), originalPolicy(source)].filter(Boolean).join(', ');
  return { url: target.href, html, offset, resources, scripts, csp, interactive };
}

async function supply(context, page, { url, html, resources, csp }, navigation) {
  const main = new URL(url);
  main.hash = '';
  let opened = false;
  let requests = 0;
  let bytesLeft = 12 * 1024 * 1024;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', async (route) => {
    const request = route.request();
    const deny = () => route.abort('blockedbyclient');
    // Even a document with no outbound access could otherwise keep requesting its own script.
    if (++requests > 96) {
      if (!page.isClosed()) await page.close().catch(() => undefined);
      return;
    }
    if (request.method() !== 'GET' || request.frame() !== page.mainFrame()) return deny();
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (request.isNavigationRequest()) {
      // A 204 prevents both a network fetch and a document replacement. A navigation
      // is only a candidate for the host to recheck after the trusted click is confirmed.
      if (opened && navigation.active) {
        navigation.requests.push(request.url());
        return route.fulfill({ status: 204, headers });
      }
      if (opened || request.url() !== main.href) return deny();
      opened = true;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: {
          ...headers,
          'content-security-policy': csp,
          'x-dns-prefetch-control': 'off',
        },
        body: html,
      });
    }
    const asset = resources.get(request.url());
    if (!asset) return deny();
    const kind = SCRIPT_TYPES.has(asset.contentType)
      ? 'script'
      : asset.contentType === 'text/css'
        ? 'stylesheet'
        : 'image';
    if (request.resourceType() !== kind) return deny();
    bytesLeft -= asset.body.length;
    if (bytesLeft < 0) return deny();
    return route.fulfill({ ...asset, headers });
  });
}

// Evaluated by the driver in the same viewport as the screenshot, with page scripts disabled.
function visiblePage(top) {
  if (!document.body || top >= (document.scrollingElement ?? document.documentElement).scrollHeight)
    return null;
  if (top !== undefined) window.scrollTo({ top, behavior: 'instant' });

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
  // Only expose the shape of a simple public search. No browser submission or field values.
  function pointOf(control) {
    if (!shown(control) || control.matches(':disabled') || control.closest('[inert],[hidden]'))
      return;
    if (
      control.hasAttribute('formaction') ||
      control.hasAttribute('formmethod') ||
      control.hasAttribute('formenctype') ||
      control.hasAttribute('formtarget') ||
      control.hasAttribute('formnovalidate')
    )
      return;
    const box = clipOf(control);
    return box && hit(control, control.getBoundingClientRect(), box);
  }

  function searchForm() {
    const forms = document.querySelectorAll('form');
    if (!forms.length || forms.length > 32) return;
    const fields = document.querySelectorAll('input,button,select,textarea,object,fieldset,output');
    if (fields.length > 256) return;
    const matches = [];
    for (const form of forms) {
      if (!(form instanceof HTMLFormElement)) continue;
      // A named control can shadow a form property. Do not use its value as a method or destination.
      const attr = (name) => Element.prototype.getAttribute.call(form, name);
      if ((attr('method') ?? 'get').toLowerCase() !== 'get' || attr('target') !== null) continue;
      const raw = attr('action');
      if (!raw || raw.length > 1024 || /[?#\\\s]/u.test(raw)) continue;
      const action = URL.parse(raw, document.baseURI);
      if (
        !action ||
        action.protocol !== 'https:' ||
        action.origin !== location.origin ||
        action.username ||
        action.password ||
        !/\/search(?:\/|\.html|\.php)?$/u.test(action.pathname)
      )
        continue;

      // Include associated controls outside the form and image inputs omitted by form.elements.
      const controls = [];
      for (const el of fields) {
        if (el.form === form) controls.push(el);
        if (controls.length > 2) break;
      }
      if (!controls.length || controls.length > 2) continue;
      if (Reflect.get(HTMLFormElement.prototype, 'elements', form).length !== controls.length)
        continue;
      const field = controls.find(
        (el) => el instanceof HTMLInputElement && ['text', 'search'].includes(el.type),
      );
      if (
        !field ||
        field.value ||
        field.defaultValue ||
        field.readOnly ||
        !['', 'on', 'off'].includes(field.autocomplete) ||
        !['q', 'query', 'search', 's', 'keyword'].includes(field.name) ||
        field.hasAttribute('dirname') ||
        !pointOf(field)
      )
        continue;
      const button = controls.find((el) => el !== field);
      if (button && (button.type !== 'submit' || button.name || !pointOf(button))) continue;
      matches.push({ action: action.href, field: field.name, fieldEl: field, button });
      if (matches.length > 1) return;
    }
    return matches[0];
  }

  const candidate = searchForm();
  document.adoptedStyleSheets = original;
  const search =
    candidate && pointOf(candidate.fieldEl) && (!candidate.button || pointOf(candidate.button))
      ? { action: candidate.action, field: candidate.field }
      : undefined;
  const links = [];
  for (const [a, { name, point }] of labels) {
    if (a.contains(document.elementFromPoint(point.x, point.y))) links.push({ name, url: a.href });
  }
  return {
    title: document.title.trim().slice(0, 256),
    text: text.slice(0, 8000),
    links,
    image,
    search,
    y: scrollY,
  };
}

// Keep the original layout. Chromium can downsample a viewport without navigating or reflowing.
async function capture(session, y) {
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

// Read native DOM APIs from an isolated world even if the page replaced its own JS globals.
async function inspector(session, input) {
  const { frameTree } = await session.send('Page.getFrameTree');
  if (frameTree.frame.url !== input.url) return;
  const { executionContextId } = await session.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
  });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
      contextId: executionContextId,
      expression,
      returnByValue: true,
      awaitPromise: true,
      timeout: 2000,
    });
    if (exceptionDetails) throw new Error('Cannot inspect the document');
    return result.value;
  };
  return evaluate;
}

function reader(input, page, session, evaluate, navigation) {
  let previous;
  const pause = async () => {
    await evaluate(
      'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))',
    );
    await session.send('Emulation.setScriptExecutionDisabled', { value: true });
  };
  async function view(top) {
    if (input.scripts) {
      // Suspending scripts changes Chromium's noscript visibility. Keep the fallback markup
      // hidden, as it was when the document was parsed with scripts enabled.
      await evaluate("document.querySelectorAll('noscript').forEach(node => node.remove())");
    }
    const value = await evaluate(`(${visiblePage})(${top})`);
    if (!value || page.url() !== input.url) return;
    const { title, text, links, image, search, y } = value;
    const allowed = links.filter((link) => address(link.url)).slice(0, 24);
    const screenshot = await capture(session, y);
    const hrefs = allowed.map((link) => link.url);
    const targets = input.interactive
      ? await evaluate(
          `(${visibleControls})(${screenshot.width / VIEW.width},${JSON.stringify(hrefs)})`,
        )
      : undefined;
    if (page.url() !== input.url || (!text && !image && !search && !targets?.length)) return;
    previous = { y, screenshot, hrefs };
    return {
      url: input.url,
      title,
      text,
      links: allowed,
      capture: screenshot,
      ...(search && { search }),
      ...(targets && { targets }),
    };
  }

  async function click(index) {
    const { y, screenshot, hrefs } = previous;
    if (page.url() !== input.url || (await evaluate('scrollY')) !== y) return;
    const current = await capture(session, y);
    if (screenshot.jpeg !== current.jpeg) return;
    const point = await evaluate(`globalThis.armClick(${index})`);
    if (!point || page.url() !== input.url) return;
    const { left, top, href } = point;
    if (href && (!hrefs.includes(href) || new URL(href).origin !== new URL(input.url).origin))
      return;
    navigation.active = true;
    navigation.requests = [];
    try {
      await session.send('Emulation.setScriptExecutionDisabled', { value: false });
      await page.mouse.click(left, top);
      if (!(await evaluate('globalThis.finishClick()'))) return;
      // Let the navigation interceptor observe the requested destination before returning.
      await pause();
      if (page.url() !== input.url) return;
      if (navigation.requests.length) {
        return navigation.requests.length === 1 && href && navigation.requests[0] === href
          ? { follow: href }
          : undefined;
      }
      return await view();
    } finally {
      navigation.active = false;
    }
  }
  return {
    view: async () => {
      if (input.scripts) await pause();
      return view(input.offset * VIEW.height);
    },
    click,
  };
}

export async function openTab(input, signal) {
  signal.throwIfAborted();
  const home = await mkdtemp(join(tmpdir(), 'render-'));
  let browser;
  let closing;
  const close = () =>
    (closing ??= (async () => {
      try {
        await browser?.close();
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    })());
  const stop = () => void close().catch(() => {});
  try {
    signal.throwIfAborted();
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
        '--disable-webgl',
        '--js-flags=--jitless --max-old-space-size=96',
      ],
    });
    signal.addEventListener('abort', stop, { once: true });
    signal.throwIfAborted();
    const context = await browser.newContext({
      viewport: VIEW,
      offline: true,
      javaScriptEnabled: input.scripts,
      serviceWorkers: 'block',
      acceptDownloads: false,
      reducedMotion: 'reduce',
      locale: 'ko-KR',
    });
    const page = await context.newPage();
    const navigation = { active: false, requests: [] };
    await supply(context, page, input, navigation);
    await page.goto(input.url, { timeout: 5000 });
    const session = await context.newCDPSession(page);
    const evaluate = await inspector(session, input);
    if (!evaluate) return { view: async () => undefined, close };
    return { ...reader(input, page, session, evaluate, navigation), close };
  } catch (error) {
    await close();
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
