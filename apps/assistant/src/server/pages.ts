/** The pages: which built file answers an address, in which language, and the headers all of them carry. */
import {
  builtPage,
  contentPolicy,
  languageOf,
  pageHeaders,
  staticFile,
  staticPageAt,
} from '@robota-sdk/service-kit';

import { LOCALES } from '../shared/contract';
import { PUBLIC_PAGES } from '../shared/static-pages';
import type { IEnv } from './env';
import { CLIENT_PATH, clientDocument } from './connections/oauth-client';
import { LANGUAGE } from './language';

const plain = (text: string, status: number, headers: Record<string, string> = {}) =>
  new Response(text, {
    status,
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', ...headers },
  });

/** The answer to every address that is not `/api/*` and not one of the built files. */
export async function servePage(
  request: Request,
  env: Pick<IEnv, 'ASSETS'> & Partial<Pick<IEnv, 'PUBLIC_URL'>>,
  url: URL,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return plain('Pages can only be read.', 405, { allow: 'GET, HEAD' });
  if (url.pathname === CLIENT_PATH && env.PUBLIC_URL && new URL(env.PUBLIC_URL).origin === url.origin &&
      url.protocol === 'https:') {
    const response = Response.json(clientDocument(env.PUBLIC_URL), {
      headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const {
    path,
    page = 'missing',
    locale: asked,
  } = staticPageAt(url, {
    pages: PUBLIC_PAGES,
    locales: LOCALES,
  });
  const app = path === '/app' || path.startsWith('/app/');
  const language = languageOf(request, asked, LANGUAGE);
  const answer = await builtPage(env.ASSETS, url, {
    file: app ? 'index.html' : staticFile(page, language.locale),
    status: page === 'missing' && !app ? 404 : 200,
    headers: pageHeaders({
      'content-security-policy':
        contentPolicy({ workers: true }) + (app ? '; frame-src https://live.browser.run' : ''),
      'referrer-policy': 'no-referrer',
      ...(app ? {} : language.headers),
    }),
  });
  if (!answer) return plain('This page is away for a moment. Please try again.', 503);
  return request.method === 'HEAD' ? new Response(null, answer) : answer;
}
