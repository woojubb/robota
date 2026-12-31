/** Public GETs run here. The isolated Chromium process receives a closed set of resources and no keys. */
import { createHash, randomBytes } from 'node:crypto';
import type { IEgressDeps } from '@robota-sdk/agent-core/node';
import type { IBrowserPage, TBrowserReader } from '@robota-sdk/agent-platform-robota';
import {
  browserAddress,
  checkedBrowserTargets,
  browserSearchForm,
  validBrowserCapture,
} from '@robota-sdk/agent-platform-robota/contract';
import { Parser } from 'htmlparser2';

import { BROWSER_SCOPE, MANAGED_RENDER, MAX_RENDER_BYTES, TEST_RENDER } from './browser-protocol.js';
import { bodyOf } from './response-body.js';
import { browserHtml, publicPages, Refused } from './web-page.js';

const ASSETS = 8;
const CANDIDATES = 32;
const ASSET_BYTES = 384_000;
const JS = ['text/javascript', 'application/javascript'];
const IMAGES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];

interface IResource {
  url: URL;
  types: string[];
}

/** Pages can run their own code, but cannot request additional resources through the renderer. */
export function resources(
  html: string,
  at: URL,
  allow: (target: URL) => boolean,
  policy = '',
  interactive = false,
) {
  const assets: IResource[] = [];
  const clickHashes = new Set<string>();
  const considered = new Set<string>();
  const safePolicy = /^[ -~]{0,8192}$/u.test(policy);
  let scripts = false;
  let attempts = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (
        interactive &&
        safePolicy &&
        attrs.onclick &&
        clickHashes.size < 32 &&
        attrs.onclick.length <= 4096
      ) {
        scripts = true;
        clickHashes.add(createHash('sha256').update(attrs.onclick).digest('base64'));
      }
      const css = name === 'link' && attrs.rel?.toLowerCase() === 'stylesheet';
      const script = name === 'script';
      if (script) {
        const type = attrs.type?.trim().toLowerCase();
        if (!safePolicy || (type && type !== 'module' && !JS.includes(type))) return;
        scripts = true;
      }
      const raw = css ? attrs.href : name === 'img' || script ? attrs.src : undefined;
      if (!raw || assets.length >= ASSETS || ++attempts > CANDIDATES || raw.length > 1024) return;
      const target = URL.parse(raw, at);
      if (!target || target.href === at.href || considered.has(target.href)) return;
      considered.add(target.href);
      if (script && !/\.m?js$/iu.test(target.pathname)) return;
      if (allow(target))
        assets.push({ url: target, types: script ? JS : css ? ['text/css'] : IMAGES });
    },
  });
  parser.end(html);
  return {
    assets,
    options: scripts
      ? {
          scripts: true,
          ...(clickHashes.size ? { clickHashes: [...clickHashes] } : {}),
          ...(policy ? { policy } : {}),
        }
      : {},
  };
}

async function assetBody(response: Response, types: string[]) {
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!contentType || !types.includes(contentType)) return;
  const { bytes, more } = await bodyOf(response, ASSET_BYTES);
  if (more || !bytes.length) return;
  return { contentType, base64: Buffer.from(bytes).toString('base64') };
}

function checked(value: unknown, url: string): IBrowserPage {
  const page = value as IBrowserPage;
  if (
    !page ||
    page.url !== url ||
    typeof page.title !== 'string' ||
    typeof page.text !== 'string' ||
    !Array.isArray(page.links) ||
    page.links.length > 24 ||
    !page.links.every(
      (link) => link && typeof link.url === 'string' && typeof link.name === 'string',
    ) ||
    !validBrowserCapture(page.capture)
  )
    throw new Refused('render-unavailable');
  const search = browserSearchForm(page.search, new URL(url));
  return {
    ...(search ? { search } : {}),
    title: page.title.slice(0, 200),
    url,
    text: page.text.slice(0, 8000),
    links: page.links.map(({ url: href, name }) => ({ url: href, name: name.slice(0, 120) })),
    capture: page.capture,
  };
}

export function browserReader(
  token: string,
  deps: IEgressDeps = {},
  send = fetch,
  host: 'managed' | 'test' = 'managed',
): TBrowserReader {
  const render = host === 'test' ? TEST_RENDER : MANAGED_RENDER;
  const read = publicPages(deps);
  async function dispatch(scope: string, body: string, bounded: AbortSignal): Promise<unknown> {
    bounded.throwIfAborted();
    try {
      const answer = await send(render, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          [BROWSER_SCOPE]: scope,
        },
        redirect: 'error',
        body,
        signal: bounded,
      });
      if (!answer.ok) {
        await answer.body?.cancel();
        throw new Refused('render-unavailable');
      }
      const { bytes, more } = await bodyOf(answer, 160_000);
      bounded.throwIfAborted();
      if (more) throw new Refused('too-large');
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused('render-unavailable');
    }
  }

  async function open(
    scope: string,
    url: URL,
    { signal, offset, withhold, interactive }: Parameters<TBrowserReader>[1],
  ): ReturnType<TBrowserReader> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(40_000)]);
    const allow = (target: URL) =>
      target.origin === url.origin && !!browserAddress(target.href, withhold);
    try {
      if (!Number.isInteger(offset) || offset < 0 || offset > 15 || !allow(url))
        throw new Refused('not-allowed');
      const { html, at, policy } = await read(
        url,
        bounded,
        async (answer, at) => ({
          html: await browserHtml(answer),
          policy: answer.headers.get('content-security-policy') ?? '',
          at,
        }),
        allow,
        'text/html',
      );
      const load = AbortSignal.any([bounded, AbortSignal.timeout(3000)]);
      const { assets, options } = resources(html, at, allow, policy, interactive);
      const fetched = await Promise.all(
        assets.map(async ({ url: resource, types }) => {
          const part = await read(
            resource,
            load,
            (response) => assetBody(response, types),
            allow,
            types.join(','),
          ).catch(() => undefined);
          return part ? [{ url: resource.href, ...part }] : [];
        }),
      );
      bounded.throwIfAborted();
      // Older renderers ignore new fields but reject scripts mixed into their static assets.
      const parts = fetched.flat();
      const scriptAssets = parts.filter((part) => JS.includes(part.contentType));
      const body = JSON.stringify({
        url: at.href,
        html,
        offset,
        ...(interactive ? { interactive: true } : {}),
        ...options,
        assets: parts.filter((part) => !JS.includes(part.contentType)),
        ...(scriptAssets.length ? { scriptAssets } : {}),
      });
      if (Buffer.byteLength(body) > MAX_RENDER_BYTES) throw new Refused('too-large');
      const value = await dispatch(scope, body, bounded);
      const page = checked(value, at.href);
      return interactive ? attach(scope, page, value, withhold) : page;
    } catch (error) {
      signal.throwIfAborted();
      return { refused: error instanceof Refused ? error.refusal : 'unreachable' };
    }
  }

  // Only this per-view closure holds the one-use server capability. Neither model arguments
  // nor persisted navigation state can select a different tab.
  async function attach(
    scope: string,
    page: IBrowserPage,
    value: unknown,
    withhold?: readonly string[],
  ): Promise<IBrowserPage> {
    const frame = (value as { interaction?: { handle?: unknown; targets?: unknown } }).interaction;
    const handle = frame?.handle;
    if (typeof handle !== 'string' || !/^[a-f0-9]{64}$/u.test(handle)) return page;
    const targets = checkedBrowserTargets(frame?.targets, page.capture);
    const drop = async () => {
      // Renderer expiry also protects a cancelled run or a lost release response.
      try {
        await dispatch(scope, JSON.stringify({ release: handle }), AbortSignal.timeout(1500));
      } catch {
        return;
      }
    };
    if (!targets.length) {
      await drop();
      return page;
    }
    let consumed = false;
    const previous = new URL(page.url);
    const links = new Set(page.links.map((link) => link.url));
    page.interaction = {
      targets,
      async release() {
        if (consumed) return;
        consumed = true;
        await drop();
      },
      async click(x, y, signal) {
        const target = targets.find((t) => t.x === x && t.y === y);
        if (consumed || !target) return { refused: 'not-allowed' };
        consumed = true;
        try {
          const bounded = AbortSignal.any([signal, AbortSignal.timeout(40_000)]);
          const result = await dispatch(scope, JSON.stringify({ click: { handle, x, y } }), bounded);
          bounded.throwIfAborted();
          if (result && typeof result === 'object' && 'follow' in result) {
            const address = result.follow;
            const to = typeof address === 'string' ? browserAddress(address, withhold) : undefined;
            if (
              target.kind !== 'link' ||
              Object.keys(result).length !== 1 ||
              !to ||
              to.origin !== previous.origin ||
              !links.has(to.href) ||
              to.href === previous.href
            )
              return { refused: 'not-allowed' };
            // The isolated renderer never handles live navigation. Reapply the full public
            // reader policy including robots, pinned addresses and every redirect.
            return await open(scope, to, { offset: 0, signal: bounded, withhold, interactive: true });
          }
          if (target.kind !== 'button') return { refused: 'not-allowed' };
          return attach(scope, checked(result, previous.href), result, withhold);
        } catch (error) {
          await drop();
          signal.throwIfAborted();
          return { refused: error instanceof Refused ? error.refusal : 'unreachable' };
        }
      },
    };
    return page;
  }
  // The reader is shared across runs. Only a fresh root read can allocate placement.
  return (url, options) => open(randomBytes(32).toString('hex'), url, options);
}
