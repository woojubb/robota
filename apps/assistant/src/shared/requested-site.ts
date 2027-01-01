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

export interface IReadingDetails {
  gender: 'male' | 'female';
  slot?: number;
}

export interface IReadingBirth extends Partial<IReadingDetails> {
  date: string;
}

/** The form offers twelve two-hour intervals, beginning at 23:30 local wall time. */
export function readingRange(slot: number): string {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 12) throw new RangeError('Invalid time range');
  const hour = (offset: number) => String((slot * 2 + offset) % 24).padStart(2, '0');
  return hour(23) + ':30–' + hour(1) + ':29';
}

// Only the coarsened range is needed beyond this parser. Never infer a time zone from a birthday.
function timeRange(input: string): number | null | undefined {
  const text = input.replace(
    /^(\d{1,2}:\d\d)(am|pm)$/iu,
    (_: string, clock: string, period: string) =>
      (period.toLowerCase() === 'am' ? '\uc624\uc804' : '\uc624\ud6c4') + clock,
  );
  const match =
    /^(\uc624\uc804|\uc624\ud6c4|\ubc24|\uc800\ub141|\uc544\uce68|\uc0c8\ubcbd)?(\d{1,2})(?:\uc2dc(?:(\d{1,2})\ubd84|\ubc18)?|:(\d{2}))$/u.exec(
      text,
    );
  if (!match)
    return /^[\d:\uc624\uc804\ud6c4\ubc24\uc800\ub141\uc544\uce68\uc0c8\ubcbd\uc2dc\ubd84\ubc18]+$/u.test(
      text,
    )
      ? null
      : undefined;
  const [, period, hours, minutes, numeric] = match;
  let h = Number(hours);
  const m = Number(minutes ?? numeric ?? (text.endsWith('\ubc18') ? 30 : 0));
  if (h > 23 || m > 59) return null;
  if (period) {
    if (h === 0 || h > 12) return null;
    if (period === '\uc624\uc804' || period === '\uc624\ud6c4')
      h = (h % 12) + (period === '\uc624\ud6c4' ? 12 : 0);
    if (period === '\ubc24' || period === '\uc800\ub141') {
      if (h === 12 && period === '\ubc24') h = 0;
      else if (h >= 6 && h <= 11) h += 12;
      else return null;
    }
    if ((period === '\uc544\uce68' || period === '\uc0c8\ubcbd') && h === 12) return null;
  }
  return Math.floor(((h * 60 + m + 30) % 1440) / 120);
}

// Use a broader vocabulary for privacy than for selection. A date in a
// different order or calendar stays local even with extra form fields.
function unsupportedBirth(words: string): null | undefined {
  const stripped = words
    .replace(
      /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/giu,
      '#',
    )
    .replace(/(\d)(?:st|nd|rd|th)\b/giu, '$1');
  if (
    !/\d{6,}|\d{1,4}[\s./\ub144-]+\d{1,4}[\s./\uc6d4-]+\d{1,4}|#\.?[\s-]*\d{1,2}[,\s-]+\d{2,4}|\d{1,2}[\s-]*#\.?[,\s-]+\d{2,4}/u.test(
      stripped,
    )
  )
    return;
  const remaining = stripped
    .replace(
      /\uc0dd\ub144\uc6d4\uc77c|\uc591\ub825|\uc74c\ub825|\uc724\ub2ec|\ud3c9\ub2ec|\uc624\uc804|\uc624\ud6c4|\uc544\uce68|\ubc24|\uc800\ub141|\uc0c8\ubcbd|\uc131\ubcc4|\ub0a8[\uc131\uc790]?|\uc5ec[\uc131\uc790]?|\ubaa8\ub984|\ubbf8\uc0c1|\ucd9c\uc0dd|\ud0dc\uc5b4\ub0ac\uc5b4(?:\uc694)?|[\uc0dd\ub144\uc6d4\uc77c\uc2dc\ubd84\ubc18\uc5d0]/gu,
      '',
    )
    .replace(
      /solar|lunar|am|pm|gender|female|male|unknown|birth|time|born|date|at|of|[0-9\s#:.,()/-]/giu,
      '',
    );
  return remaining ? undefined : null;
}

/** Keep a malformed standalone correction private (null). Other tasks return undefined. */
export function readingBirthInput(text: string): IReadingBirth | null | undefined {
  const reply = text
    .trim()
    .normalize('NFKC')
    .replace(/^(?:\uc0dd\ub144\uc6d4\uc77c(?:\uc740|\uc774)?|date of birth|born|dob)\s*:?\s*/iu, '')
    .replace(
      /(?:\uc774\uc57c|\uc785\ub2c8\ub2e4|\uc774\uc5d0\uc694|\uc608\uc694|\uc57c)?[.]?$/u,
      '',
    )
    .trim();
  const calendar = /^(\uc591\ub825|\uc74c\ub825|solar|lunar)\s*:?\s*/iu.exec(reply);
  const words = reply.slice(calendar?.[0].length ?? 0);
  const date =
    /^(?:\d{4}\ub144\s*\d{1,2}\uc6d4\s*\d{1,2}\uc77c|\d{4}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{1,2})/u.exec(
      words,
    )?.[0] ?? words;
  const tail = words.slice(date.length);
  const rest = tail
    .replace(/^\s+at\s+(?=\d)/iu, '')
    .replace(/\s+/gu, '')
    .replace(/^(?:\uc0dd|\ucd9c\uc0dd)?,?/u, '')
    .replace(/(?:\uc5d0?\ud0dc\uc5b4\ub0ac\uc5b4(?:\uc694)?|\ucd9c\uc0dd)$/u, '');
  const gender = /,?(\ub0a8\uc131|\ub0a8\uc790|\uc5ec\uc131|\uc5ec\uc790|male|female)$/iu.exec(
    rest,
  );
  const time = gender ? rest.slice(0, gender.index) : rest;
  const slot = time ? timeRange(time) : undefined;
  // Do not infer a calendar conversion, split a run of digits, or give a
  // standalone correction to the model just because a field is unsupported.
  if (time && slot === undefined) return unsupportedBirth(words);
  if (slot === null) return null;
  if (/\d$/u.test(date) && /^\d/u.test(tail)) return null;
  const fields = /^(\d{4})\ub144\s*(\d{1,2})\uc6d4\s*(\d{1,2})\uc77c$/u.exec(date);
  const numeric = /^(\d{4})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{1,2})$/u.exec(date);
  const parts = fields ? fields.slice(1) : numeric && [numeric[1], numeric[3], numeric[4]];
  if (!parts) return unsupportedBirth(words);
  if (/^(?:\uc74c\ub825|lunar)$/iu.test(calendar?.[1] ?? '')) return null;
  const value = parts.map((part) => part.padStart(2, '0')).join('-');
  if (!isDate(value)) return null;
  return {
    date: value,
    ...(slot !== undefined ? { slot } : {}),
    ...(gender ? { gender: /^(?:\ub0a8|male)/iu.test(gender[1]) ? 'male' : 'female' } : {}),
  };
}

/** Only a complete year-first calendar date can be offered for a reviewed form. */
export function readingDate(text: string): string | undefined {
  return readingBirthInput(text)?.date;
}
