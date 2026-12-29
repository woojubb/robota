import {
  browserAddress,
  checkedBrowserTargets,
  type IBrowserCapture,
  type IBrowserTarget,
} from '@robota-sdk/agent-platform-robota/contract';

import { remoteAddress } from '../shared/remote-browser';

export type TMove = { action: 'click'; x: number; y: number } | { action: 'up' | 'down' };
export type TObservation =
  { manual: true } | { capture: IBrowserCapture; targets: IBrowserTarget[] };
// 'changed' is emitted only before dispatch and only for the same document.
export type TProgress = 'moved' | 'stale' | 'manual' | 'changed';

export interface INavigationMethods {
  'Page.createIsolatedWorld': { executionContextId: number };
  'Runtime.evaluate': { result: { value?: unknown }; exceptionDetails?: unknown };
  'Page.navigate': { frameId: string; loaderId?: string; isDownload?: boolean; errorText?: string };
}
type TSend = <K extends keyof INavigationMethods>(
  method: K,
  params: Record<string, unknown>,
) => Promise<INavigationMethods[K]>;

export interface IAnchor {
  x: number;
  y: number;
  href: string;
}

interface IPage {
  frameId: string;
  url: string;
  viewport: { clientWidth: number; clientHeight: number };
}

// A fixed reader in an isolated world. Never interpolate model or site text into code.
// No form values, text, page scripts, markup or browser storage leave the tab.
const READ = String.raw`(async () => {
  if (document.readyState === 'loading')
    await new Promise(resolve => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
  const shown = node => {
    if (!node.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
    const box = node.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && box.bottom > 0 && box.right > 0 &&
      box.top < innerHeight && box.left < innerWidth;
  };
  const privateFields = [
    'input[type="password" i]', '[autocomplete~="one-time-code" i]',
    '[autocomplete~="current-password" i]', '[autocomplete~="new-password" i]',
    '[autocomplete*="cc-" i]', 'input[name*="otp" i]', 'input[id*="otp" i]',
    'iframe', 'object', 'embed'
  ].join(',');
  if (Array.from(document.querySelectorAll(privateFields)).some(shown)) return null;
  if (document.querySelector('base[target]')) return [];
  const excluded = [
    'form', '[form]', 'label', 'button', '[role="button"]', '[role="form"]',
    '[contenteditable]', '[hidden]',
    '[inert]', '[onclick]', '[aria-disabled="true"]', '[aria-hidden="true"]'
  ].join(',');
  const anchors = document.querySelectorAll('a[href]');
  const choices = [];
  for (let i = 0; i < Math.min(anchors.length, 512) && choices.length < 48; i++) {
    const link = anchors[i];
    if (!(link instanceof HTMLAnchorElement) || !shown(link) || link.closest(excluded) ||
        link.matches('[download],[ping],[target]:not([target="_self" i]),[role]:not([role="link"])') ||
        link.querySelector('input,textarea,select,button,a[href],[contenteditable]')) continue;
    const href = link.href;
    if (href.length > 1024 || href === location.href || link.origin !== location.origin) continue;
    const rect = link.getBoundingClientRect();
    const x = (rect.left + rect.right) / 2, y = (rect.top + rect.bottom) / 2;
    if (document.elementFromPoint(x, y)?.closest('a[href]') === link)
      choices.push({x, y, href, link});
  }
  // Reject centers behind pointer-transparent overlays as well.
  const original = document.adoptedStyleSheets.slice();
  const overlays = new CSSStyleSheet();
  overlays.replaceSync('* { pointer-events: auto !important }');
  try {
    document.adoptedStyleSheets = [...original, overlays];
    return choices.filter(({x, y, link}) => document.elementFromPoint(x, y)?.closest('a[href]') === link)
      .map(({x, y, href}) => ({x, y, href}));
  } finally {
    document.adoptedStyleSheets = original;
  }
})()`;

async function evaluate(send: TSend, contextId: number, expression: string) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    contextId,
    expression,
    awaitPromise: true,
    returnByValue: true,
    silent: true,
    timeout: 3000,
  });
  if (exceptionDetails || result.value === undefined) throw new Error('Observation unavailable');
  return result.value;
}

export async function inspect(send: TSend, page: IPage) {
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: page.frameId });
  if (!Number.isSafeInteger(executionContextId) || executionContextId <= 0)
    throw new Error('Observation unavailable');
  const values = await evaluate(send, executionContextId, READ);
  if (values === null) return;
  if (!Array.isArray(values) || values.length > 48) throw new Error('Observation unavailable');
  const links: IAnchor[] = [];
  const origin = new URL(page.url).origin;
  for (const item of values) {
    const { x, y, href } = item;
    if (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      x >= 0 &&
      x < page.viewport.clientWidth &&
      y >= 0 &&
      y < page.viewport.clientHeight &&
      href !== page.url &&
      remoteAddress(href)?.origin === origin &&
      browserAddress(href)
    )
      links.push({ x, y, href });
  }
  return { links, executionContextId };
}

export function targets(links: IAnchor[], page: IPage, capture: IBrowserCapture) {
  return checkedBrowserTargets(
    links.slice(0, 24).map(({ x, y }) => ({
      x: Math.floor((x * capture.width) / page.viewport.clientWidth),
      y: Math.floor((y * capture.height) / page.viewport.clientHeight),
      kind: 'link',
    })),
    capture,
  );
}

export async function scroll(send: TSend, contextId: number, direction: 'up' | 'down') {
  const change = direction === 'up' ? '-0.8' : '0.8';
  return (
    (await evaluate(
      send,
      contextId,
      `(() => {
      const before = scrollY;
      window.scrollBy({top: innerHeight * ${change}, behavior: 'instant'});
      return before !== scrollY;
    })()`,
    )) === true
  );
}
