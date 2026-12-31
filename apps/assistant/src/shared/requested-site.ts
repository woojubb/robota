import { isDate } from '@robota-sdk/service-kit';
import { checkedAddress } from './browser-destination';

const PORTAL =
  /(?:^|[^\p{L}\p{N}.@_-])(?:\ub124\uc774\ubc84|(?:naver|(?:www\.)?naver\.com)(?![\w-]|\.(?!\s|$)))/iu;
const READING =
  /\uc6b4\uc138|\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4|\b(?:fortune(?!\s+500)|horoscope|love reading)\b/iu;
const INTENT =
  /\uac80\uc0c9|\ucc3e\uc544|\uccd0\s*\uc918|\uce58\uace0|\ubd10\s*(?:\uc918|\uc8fc\uc2e4\ub798|\uc904\ub798|\uc8fc\uc138\uc694)|\uc811\uc18d|\ubcf4\uc5ec|\uc54c\ub824|\uc54c\uace0\s*\uc2f6|\uc5f4\uc5b4|\uac00\uc11c|\ud655\uc778|\b(?:open|search|look up|find|show|check|get|read)\b/iu;
const OFFLINE =
  /\ub9d0\uace0|\ud558\uc9c0\s*\ub9c8|\uc9c0\s*\ub9d0|\uc9c0\s*\uc54a|\uc5c6\uc774|\b(?:offline|no web|not|don't|don’t|without|never|instead)\b/iu;
// In a correction, the refusal can apply to a local answer rather than the site.
const REJECT_LOCAL =
  /(?:desk|\uc790\uccb4|\uadf8\ub7f0|\uadf8\uac70|\uadf8\uac83|\ub85c\uceec)\s*(?:\uc6b4\uc138|\uacb0\uacfc|\uac70|\ub2f5\ubcc0)?\s*\ub9d0\uace0|\b(?:instead of|not|without|never|don’t|don't)\s+(?:(?:using|use)\s+)?(?:desk|(?:a |the )?local (?:reading|fortune))\b/giu;
const DIFFERENT =
  /\ub0b4\uc77c|\uc5b4\uc81c|\uc8fc\uac04|\uc6d4\uac04|\uc2e0\ub144|\ub760\ubcc4|\ubcc4\uc790\ub9ac|\b(?:tomorrow|yesterday|weekly|monthly|annual)\b/iu;
const LOOKUP =
  /https:\/\/|\uc6f9\uc5d0\uc11c|\uc778\ud130\ub137|\uc0ac\uc774\ud2b8|\uac80\uc0c9|\ud648\ud398\uc774\uc9c0|\b(?:web|online|website|search|browse)\b/iu;
const PASSAGE =
  /(?:\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4|\uc6b4\uc138|love(?: horoscope| reading)?|horoscope|fortune)\s*[:：]\s*\S|(?:\uc6b4\uc138|\uc560\uc815\uc6b4)\s*\uacb0\uacfc(?:\uc57c|\uc608\uc694|\uc785\ub2c8\ub2e4)/iu;

export function readingIntent(text: string) {
  const request = text.trim().normalize('NFC');
  if (!READING.test(request)) return;
  if (PASSAGE.test(request)) return 'passage';
  if (OFFLINE.test(request.replace(REJECT_LOCAL, ' '))) return;
  if (!PORTAL.test(request)) return LOOKUP.test(request) ? 'lookup' : undefined;
  if (!INTENT.test(request) || DIFFERENT.test(request) || /@|[\r\n]/u.test(request))
    return 'lookup';
  const addresses = request.match(/https?:\/\/\S+/giu) ?? [];
  if (
    addresses.length > 1 ||
    addresses.some((url) => !/^https:\/\/(?:www\.)?naver\.com\/?$/iu.test(url))
  )
    return 'lookup';
  return 'handoff';
}

export function readingFocus(text: string): 'daily' | 'love' {
  return /\uc560\uc815\uc6b4|\uc5f0\uc560\uc6b4|\uc5f0\uc560|\uc560\uc815|\b(?:love|romance|romantic|relationships?)\b/iu.test(
    text.normalize('NFC'),
  )
    ? 'love'
    : 'daily';
}

/** Rebuild the fixed public URL for each person. Never include their message or profile. */
export function readingURL(): URL {
  const destination = new URL('https://search.naver.com/search.naver');
  destination.searchParams.set('query', '\uc624\ub298\uc758 \uc6b4\uc138');
  return destination;
}

export function readingDestination(text: string): URL | undefined {
  return readingIntent(text) === 'handoff' ? checkedAddress(readingURL().href) : undefined;
}

export const READING_CONTEXT_MS = 30 * 60_000;

/** Ambiguous standalone replies need the same privacy as valid dates, without authorizing a value.
 * Return null for a date-like answer and undefined for unrelated conversation. */
export function readingDateInput(text: string): string | null | undefined {
  const date = text
    .trim()
    .normalize('NFKC')
    .replace(/^(?:\uc0dd\ub144\uc6d4\uc77c(?:\uc740|\uc774)?|date of birth|born|dob)\s*:?\s*/iu, '')
    .replace(/(?:\uc774\uc57c|\uc785\ub2c8\ub2e4|\uc774\uc5d0\uc694|\uc608\uc694)?[.]?$/u, '')
    .trim();
  const fields = /^(\d{4})\ub144\s*(\d{1,2})\uc6d4\s*(\d{1,2})\uc77c$/u.exec(date);
  const numeric = /^(\d{4})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{1,2})$/u.exec(date);
  const parts = fields ? fields.slice(1) : numeric && [numeric[1], numeric[3], numeric[4]];
  if (!parts) {
    if (/^\d{6,8}$/u.test(date) || /^\d{1,4}(?:[\s./-]+\d{1,4}){2}$/u.test(date)) return null;
    if (/^\d{1,4}\s*\ub144\s*\d{1,2}\s*\uc6d4\s*\d{1,2}\s*\uc77c?$/u.test(date)) return null;
    const words = date.replace(
      /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/iu,
      '#',
    );
    if (
      words !== date &&
      /^(?:#\.?[\s-]+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)?[\s-]+#\.?)[,\s-]+\d{2,4}$/iu.test(
        words,
      )
    )
      return null;
    return;
  }
  const value = parts.map((part) => part.padStart(2, '0')).join('-');
  return isDate(value) ? value : null;
}

/** Only a complete year-first calendar date can be offered for a reviewed form. */
export function readingDate(text: string): string | undefined {
  return readingDateInput(text) ?? undefined;
}
