import { expect, it } from 'vitest';

import { routePage, servePage } from '../pages';

const assets = {
  fetch: (request: Request) => Promise.resolve(new Response(new URL(request.url).pathname)),
};

const policy = (ancestors: string) =>
  `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors ${ancestors}`;
const EVERY = {
  'cache-control': 'no-cache',
  'content-type': 'text/html; charset=utf-8',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
};
const CLOSED = {
  ...EVERY,
  'content-security-policy': policy("'none'"),
  'x-frame-options': 'DENY',
};
const guessed = { ...CLOSED, 'content-language': 'ko', vary: 'accept-language' };
const named = (locale: string) => ({ ...CLOSED, 'content-language': locale });
const agent = { ...CLOSED, 'x-robots-tag': 'noindex' };
const embedded = {
  ...EVERY,
  'content-security-policy': policy('https:'),
  'x-robots-tag': 'noindex',
};

it.each([
  ['/', 200, '/landing-ko.html', guessed],
  ['/ko', 200, '/landing-ko.html', named('ko')],
  ['/en', 200, '/landing-en.html', named('en')],
  ['/?lang=en', 200, '/landing-en.html', named('en')],
  ['/terms', 200, '/terms-ko.html', guessed],
  ['/terms?lang=en', 200, '/terms-en.html', named('en')],
  ['/privacy', 200, '/privacy-ko.html', guessed],
  ['/privacy?lang=en', 200, '/privacy-en.html', named('en')],
  ['/app', 200, '/index.html', CLOSED],
  ['/app/agents/x', 200, '/index.html', CLOSED],
  ['/nowhere', 404, '/index.html', CLOSED],
  ['/a/abcdefghjk', 200, '/chat.html', agent],
  ['/a/abcdefghjk?embed=1', 200, '/chat.html', embedded],
  ['/a/unknownxyz', 404, '/chat.html', agent],
  ['/a/unknownxyz?embed=1', 404, '/chat.html', embedded],
])('%s answers with these headers and no other', async (path, status, file, headers) => {
  const request = new Request(`https://desk.test${path}`, { headers: { 'accept-language': 'ko' } });
  const answer = await servePage(routePage(new URL(request.url))!, request, assets, (slug) =>
    Promise.resolve(slug === 'abcdefghjk' ? { name: 'Mina', greeting: 'Hello' } : undefined),
  );
  expect(answer.status).toBe(status);
  expect(Object.fromEntries(answer.headers)).toEqual(headers);
  expect(await answer.text()).toBe(file);
});
