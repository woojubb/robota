import { safeEqual } from '@robota-sdk/service-kit';

import { MAX_RENDER_BYTES } from '../src/browser-protocol.js';

/** The application grant and the relay credential have different audiences. */
export interface ITestBrowser {
  TEST_BROWSER_ACCESS?: string;
  TEST_BROWSER_ORIGIN?: string;
  TEST_BROWSER_TOKEN?: string;
}

function configured(env: ITestBrowser) {
  const { TEST_BROWSER_ACCESS: access, TEST_BROWSER_TOKEN: token, TEST_BROWSER_ORIGIN: origin } = env;
  const valid = /^[A-Za-z0-9_-]{43}$/u;
  if (!access || !token || access === token || !valid.test(access) || !valid.test(token)) return;
  if (!origin || !URL.canParse(origin)) return;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) return;
  return { access, token, origin };
}

/** A project key alone cannot opt a run into a different recipient. */
export async function testBrowserGrant(request: Request, env: ITestBrowser): Promise<boolean> {
  const offered = request.headers.get('x-robota-browser-access');
  if (!offered || offered.length !== 43 || request.method !== 'PUT') return false;
  const host = configured(env);
  return !!host && safeEqual(host.access, offered, host.access);
}

export function testRenderer(env: ITestBrowser, send: typeof fetch = fetch) {
  const host = configured(env);
  if (!host) return;
  return async (checked: Request, scope: string) => {
    try {
      // The private entry forwards only JSON. The scope belongs outside the document.
      const body = new TextEncoder().encode(JSON.stringify({ scope, request: await checked.json() }));
      if (body.byteLength > MAX_RENDER_BYTES) return new Response(null, { status: 413 });
      const response = await send(host.origin + '/render', {
        method: 'POST',
        redirect: 'manual',
        headers: { authorization: 'Bearer ' + host.token, 'content-type': 'application/json' },
        body,
        signal: checked.signal,
      });
      if (response.status === 200 && response.headers.get('content-type')?.split(';')[0] === 'application/json')
        return response;
      await response.body?.cancel();
    } catch {
      // Never log the destination, document, handle or credentials.
    }
    return new Response(null, { status: 502 });
  };
}
