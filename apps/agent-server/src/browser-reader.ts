/** Public GETs run here. The isolated Chromium process receives a closed set of resources and no keys. */
import type { IEgressDeps } from '@robota-sdk/agent-core/node';
import type { IBrowserPage, TBrowserReader } from '@robota-sdk/agent-platform-robota';
import { browserAddress, validBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';
import { Parser } from 'htmlparser2';

import { bodyOf } from './response-body.js';
import { browserHtml, publicPages, Refused } from './web-page.js';

const ASSETS = 8;
const CANDIDATES = 32;
const ASSET_BYTES = 384_000;
const ASSET_TYPES = [
  'text/css',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
];
const RENDER = 'http://browser-render.internal/render';

/** Best effort for first-screen appearance. No frames, scripts, forms or third-party requests. */
export function resources(html: string, at: URL, allow: (target: URL) => boolean) {
  const urls = new Set<string>();
  const considered = new Set<string>();
  let attempts = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      const css = name === 'link' && attrs.rel?.toLowerCase() === 'stylesheet';
      const raw = css ? attrs.href : name === 'img' ? attrs.src : undefined;
      if (!raw || urls.size >= ASSETS || ++attempts > CANDIDATES || raw.length > 1024) return;
      const target = URL.parse(raw, at);
      if (!target || target.href === at.href || considered.has(target.href)) return;
      considered.add(target.href);
      if (allow(target)) urls.add(target.href);
    },
  });
  parser.end(html);
  return [...urls];
}

async function assetBody(response: Response) {
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!contentType || !ASSET_TYPES.includes(contentType)) return;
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
    throw new Refused('unreachable');
  return {
    title: page.title.slice(0, 200),
    url,
    text: page.text.slice(0, 8000),
    links: page.links.map(({ url: href, name }) => ({ url: href, name: name.slice(0, 120) })),
    capture: page.capture,
  };
}

export function browserReader(token: string, deps: IEgressDeps = {}, send = fetch): TBrowserReader {
  const read = publicPages(deps);
  return async (url, { signal, offset, withhold }) => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(40_000)]);
    const allow = (target: URL) =>
      target.origin === url.origin && !!browserAddress(target.href, withhold);
    try {
      if (!Number.isInteger(offset) || offset < 0 || offset > 15 || !allow(url))
        throw new Refused('not-allowed');
      const { html, at } = await read(
        url,
        bounded,
        async (answer, at) => ({
          html: await browserHtml(answer),
          at,
        }),
        allow,
        'text/html',
      );
      const load = AbortSignal.any([bounded, AbortSignal.timeout(3000)]);
      const fetched = await Promise.all(
        resources(html, at, allow).map(async (href) => {
          const part = await read(
            new URL(href),
            load,
            assetBody,
            allow,
            ASSET_TYPES.join(','),
          ).catch(() => undefined);
          return part ? [{ url: href, ...part }] : [];
        }),
      );
      bounded.throwIfAborted();
      const body = JSON.stringify({ url: at.href, html, offset, assets: fetched.flat() });
      if (Buffer.byteLength(body) > 12 * 1024 * 1024) throw new Refused('too-large');
      const answer = await send(RENDER, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        redirect: 'error',
        body,
        signal: bounded,
      });
      if (!answer.ok) {
        await answer.body?.cancel();
        throw new Refused('unreachable');
      }
      const { bytes, more } = await bodyOf(answer, 160_000);
      bounded.throwIfAborted();
      if (more) throw new Refused('too-large');
      return checked(JSON.parse(new TextDecoder().decode(bytes)), at.href);
    } catch (error) {
      signal.throwIfAborted();
      return { refused: error instanceof Refused ? error.refusal : 'unreachable' };
    }
  };
}
