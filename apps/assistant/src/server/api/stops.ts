/** The small page behind the link at the end of a mail. Opening it changes nothing; its button does. */
import { escapeHtml, type TRoute } from '@robota-sdk/service-kit';

import type { TLocale } from '../../shared/contract';
import { words } from '../messages/mail';
import type { IDirectoryObject, TRemote } from '../objects';
import { readStopToken } from './stop-tokens';

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
};
const STYLE =
  ':root{color-scheme:light dark}body{font:16px/1.6 system-ui,sans-serif;max-width:32rem;margin:20vh auto 0;padding:0 1.5rem}h1{font-size:1.25rem}button{font:inherit;padding:.6rem 1.2rem}';

/** A recipient of a letter has no settings here: the browser's first language of ours decides. */
function localeOf(request: Request): TLocale {
  const accepted = request.headers.get('accept-language') ?? '';
  return /(?:^|,)\s*(ko|en)\b/iu.exec(accepted)?.[1]?.toLowerCase() === 'en' ? 'en' : 'ko';
}

function page(locale: TLocale, title: string, text: string, button?: string): string {
  const form = button ? `<form method="post"><button>${escapeHtml(button)}</button></form>` : '';
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${form}</main></body></html>`;
}

export function stopRoutes(deps: {
  secret: string;
  directory: TRemote<Pick<IDirectoryObject, 'stopLetters' | 'stopReminderMails'>>;
}): TRoute[] {
  const path = /^\/api\/stops\/([^/]+)$/u;
  const answer =
    (acts: boolean): TRoute[2] =>
    async ({ request, params }) => {
      const locale = localeOf(request);
      const { title, button, broken, ...kinds } = words[locale].stop;
      const stop = await readStopToken(deps.secret, params[0] ?? '');
      if (!stop)
        return new Response(page(locale, broken.title, broken.text), {
          status: 404,
          headers: HEADERS,
        });
      const { ask, done } = kinds[stop.kind];
      if (!acts) return new Response(page(locale, title, ask, button), { headers: HEADERS });
      if (stop.kind === 'letters') await deps.directory.stopLetters(stop.whom);
      else await deps.directory.stopReminderMails(stop.whom);
      return new Response(page(locale, title, done), { headers: HEADERS });
    };
  return [
    ['GET', path, answer(false)],
    // Mail companies post here for their own "unsubscribe" button, from anywhere and without a session.
    ['POST', path, answer(true), { pathToken: true }],
  ];
}
