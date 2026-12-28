import { expect, it } from 'vitest';

import type { IEnv } from '../env';
import { servePage } from '../pages';

const ASSETS = {
  fetch: (request: Request) => Promise.resolve(new Response(new URL(request.url).pathname)),
} as unknown as IEnv['ASSETS'];

const ALWAYS = {
  'cache-control': 'no-cache',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'content-type': 'text/html; charset=utf-8',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const app = {
  'content-security-policy':
    ALWAYS['content-security-policy'] + '; frame-src https://live.browser.run',
};
const guessed = (locale: string) => ({ 'content-language': locale, vary: 'accept-language' });
const named = (locale: string) => ({ 'content-language': locale });

it.each([
  ['/', 200, '/landing-ko.html', guessed('ko')],
  ['/ko', 200, '/landing-ko.html', named('ko')],
  ['/en', 200, '/landing-en.html', named('en')],
  ['/?lang=en', 200, '/landing-en.html', named('en')],
  ['/terms', 200, '/terms-ko.html', guessed('ko')],
  ['/terms?lang=en', 200, '/terms-en.html', named('en')],
  ['/privacy', 200, '/privacy-ko.html', guessed('ko')],
  ['/privacy?lang=en', 200, '/privacy-en.html', named('en')],
  ['/nowhere', 404, '/missing-ko.html', guessed('ko')],
  ['/nowhere?lang=en', 404, '/missing-en.html', named('en')],
  ['/app', 200, '/index.html', app],
  ['/app/memory', 200, '/index.html', app],
] as const)('%s answers with these headers and no other', async (path, status, file, own) => {
  for (const method of ['GET', 'HEAD']) {
    const request = new Request(`https://assistant.test${path}`, {
      method,
      headers: { 'accept-language': 'ko' },
    });
    const answer = await servePage(request, { ASSETS }, new URL(request.url));
    expect(answer.status).toBe(status);
    expect(Object.fromEntries(answer.headers)).toEqual({ ...ALWAYS, ...own });
    expect(await answer.text()).toBe(method === 'GET' ? file : '');
  }
});
